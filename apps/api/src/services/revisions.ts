import { errors, HttpError, PlanDocumentSchema } from '@roamtwice/contracts';
import type { Db, Prisma } from '@roamtwice/db';
import {
  applyCommands,
  CommandError,
  ENGINE_VERSION,
  hashOf,
  type PlanCommand,
  type PlanDocument,
} from '@roamtwice/domain';
import { atLeast, type Membership } from '../lib/access';
import { emit } from './outbox';

type Tx = Prisma.TransactionClient;

export interface RevisionSummary {
  readonly id: string;
  readonly number: number;
  readonly branchId: string;
  readonly parentIds: readonly string[];
  readonly authorId: string;
  readonly message: string;
  readonly createdAt: string;
  readonly docHash: string;
}

export function summarize(r: {
  id: string;
  number: number;
  branchId: string;
  parentIds: string[];
  authorId: string;
  message: string;
  createdAt: Date;
  docHash: string;
}): RevisionSummary {
  return {
    id: r.id,
    number: r.number,
    branchId: r.branchId,
    parentIds: r.parentIds,
    authorId: r.authorId,
    message: r.message,
    createdAt: r.createdAt.toISOString(),
    docHash: r.docHash,
  };
}

export function validateDocument(doc: unknown): PlanDocument {
  const parsed = PlanDocumentSchema.safeParse(doc);
  if (!parsed.success) {
    throw new HttpError(422, 'validation_failed', 'The plan is not valid', {
      fieldIssues: parsed.error.issues
        .slice(0, 20)
        .map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return parsed.data as PlanDocument;
}

/** Commands that change another traveler's personal entity need organiser rights. */
export function authorizeCommands(m: Membership, commands: readonly PlanCommand[]): void {
  if (!atLeast(m.role, 'editor')) throw errors.forbidden('Viewers cannot edit the plan');
  if (atLeast(m.role, 'organizer')) return;
  for (const c of commands) {
    if (
      (c.type === 'traveler.update' || c.type === 'traveler.remove') &&
      c.travelerId !== m.travelerId
    ) {
      throw errors.forbidden('Only organisers can change another traveler');
    }
    if (c.type === 'traveler.add') throw errors.forbidden('Only organisers can add travelers');
  }
}

/**
 * A traveler's private place (their home or starting point) can only be changed or removed by
 * that traveler, whatever their role, and nobody can make someone else's place public.
 * (There is no place.remove command; removing a traveler is an organiser action.)
 */
export function guardPrivatePlaces(
  doc: PlanDocument,
  commands: readonly PlanCommand[],
  actorTravelerId: string,
): void {
  const own = new Set(
    doc.travelers.filter((t) => t.id === actorTravelerId).map((t) => t.originPlaceId),
  );
  const isPrivate = new Set(doc.places.filter((p) => p.private).map((p) => p.id));
  for (const c of commands) {
    // Pointing your traveler at someone else's private place would reveal it to you.
    const target =
      c.type === 'traveler.update'
        ? { self: c.travelerId, origin: c.patch.originPlaceId }
        : c.type === 'traveler.add'
          ? { self: c.traveler.id, origin: c.traveler.originPlaceId }
          : null;
    if (target?.origin && isPrivate.has(target.origin)) {
      const { self, origin } = target;
      if (doc.travelers.some((t) => t.id !== self && t.originPlaceId === origin))
        throw errors.forbidden('That starting point belongs to another traveler');
    }
    if (c.type !== 'place.update') continue;
    if (own.has(c.placeId)) continue;
    if (isPrivate.has(c.placeId))
      throw errors.forbidden('Only the traveler it belongs to can change a private place');
    if (c.patch.private === false)
      throw errors.forbidden('Only the traveler it belongs to can change a private place');
  }
}

export async function lockBranch(tx: Tx, tripId: string, branchId: string) {
  const rows = await tx.$queryRaw<
    { id: string; headRevisionId: string | null; archivedAt: Date | null }[]
  >`
    SELECT id, "headRevisionId", "archivedAt" FROM branch WHERE id = ${branchId}::uuid AND "tripId" = ${tripId}::uuid FOR UPDATE`;
  const b = rows[0];
  if (!b) throw errors.notFound('Branch not found');
  if (b.archivedAt) throw errors.conflict('This branch is archived');
  const head = b.headRevisionId
    ? await tx.revision.findUnique({ where: { id: b.headRevisionId } })
    : null;
  if (!head) throw errors.conflict('Branch has no revision');
  return head;
}

export interface CommitInput {
  readonly tripId: string;
  readonly branchId: string;
  readonly baseRevision: number;
  readonly authorId: string;
  readonly message: string;
  /** Either commands applied to the head, or a full replacement document (merge/restore). */
  readonly commands?: readonly PlanCommand[];
  readonly document?: PlanDocument;
  readonly extraParentIds?: readonly string[];
}

/**
 * Commit a new immutable revision atomically: optimistic concurrency on the branch head,
 * validation, approval invalidation and an outbox event, all in one transaction.
 */
export async function commitRevision(db: Db, input: CommitInput): Promise<RevisionSummary> {
  return db.$transaction(async (tx) => {
    const head = await lockBranch(tx, input.tripId, input.branchId);
    if (head.number !== input.baseRevision) {
      throw errors.stale({
        headRevision: head.number,
        headRevisionId: head.id,
        branchId: input.branchId,
      });
    }
    let next: PlanDocument;
    try {
      next =
        input.document ??
        applyCommands(head.document as unknown as PlanDocument, input.commands ?? []);
    } catch (err) {
      if (err instanceof CommandError) throw new HttpError(422, 'validation_failed', err.message);
      throw err;
    }
    next = validateDocument(next);
    const docHash = hashOf(next);
    const rev = await tx.revision.create({
      data: {
        tripId: input.tripId,
        branchId: input.branchId,
        number: head.number + 1,
        parentIds: [head.id, ...(input.extraParentIds ?? [])],
        authorId: input.authorId,
        document: next as unknown as Prisma.InputJsonValue,
        changeSet: (input.commands ?? [
          { type: 'document.replace' },
        ]) as unknown as Prisma.InputJsonValue,
        message: input.message.slice(0, 500),
        engineVersion: ENGINE_VERSION,
        docHash,
      },
    });
    await tx.branch.update({ where: { id: input.branchId }, data: { headRevisionId: rev.id } });
    if (docHash !== head.docHash) {
      // Material change: approvals bound to the earlier revision no longer count.
      await tx.approval.updateMany({
        where: { tripId: input.tripId, branchId: input.branchId, invalidatedAt: null },
        data: { invalidatedAt: new Date(), reason: `Plan changed in revision ${rev.number}` },
      });
    }
    await emit(
      tx,
      input.tripId,
      'revision.committed',
      {
        branchId: input.branchId,
        revision: rev.number,
        revisionId: rev.id,
        authorId: input.authorId,
      },
      { branchId: input.branchId, revision: rev.number },
    );
    await tx.trip.update({
      where: { id: input.tripId },
      data: { updatedAt: new Date(), lastOpenedBranch: input.branchId },
    });
    return summarize(rev);
  });
}

export async function headOf(db: Db | Tx, tripId: string, branchId: string) {
  const branch = await db.branch.findFirst({ where: { id: branchId, tripId } });
  if (!branch?.headRevisionId) throw errors.notFound('Branch not found');
  const head = await db.revision.findUnique({ where: { id: branch.headRevisionId } });
  if (!head) throw errors.notFound('Branch has no revision');
  return { branch, head, doc: head.document as unknown as PlanDocument };
}
