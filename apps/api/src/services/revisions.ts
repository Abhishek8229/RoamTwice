import { errors, HttpError, PlanDocumentSchema } from '@roamtwice/contracts';
import type { Db, Prisma } from '@roamtwice/db';
import {
  applyCommands,
  canonicalJson,
  CommandError,
  ENGINE_VERSION,
  hashOf,
  type PlanCommand,
  type PlanDocument,
} from '@roamtwice/domain';
import { atLeast, type Membership } from '../lib/access';
import { emit } from './outbox';
import { privatePlaceOwner } from './privacy';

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
 * Private places (a traveler's home or starting point) may only be changed by the traveler they
 * belong to, whatever their role, and no traveler may be pointed at someone else's private
 * place, which would reveal it to them. Checked on the document diff, so every write path
 * (edits, merges, restores, repairs) is covered.
 */
export function guardPrivateChanges(
  before: PlanDocument,
  after: PlanDocument,
  actorTravelerId: string | null,
): void {
  const deny = () => {
    throw errors.forbidden('Only the traveler it belongs to can change a private place');
  };
  const afterPlaces = new Map(after.places.map((p) => [p.id, p]));
  const afterTravelers = new Set(after.travelers.map((t) => t.id));
  for (const p of before.places) {
    if (!p.private) continue;
    const owner = privatePlaceOwner(before, p.id);
    if (owner && owner === actorTravelerId) continue;
    const q = afterPlaces.get(p.id);
    // Dropping the place is allowed only together with the traveler it belongs to.
    if (!q) {
      if (owner && afterTravelers.has(owner)) deny();
      continue;
    }
    if (canonicalJson(q) !== canonicalJson(p)) deny();
  }
  const beforeOrigin = new Map(before.travelers.map((t) => [t.id, t.originPlaceId]));
  for (const t of after.travelers) {
    if (beforeOrigin.get(t.id) === t.originPlaceId) continue;
    const place = afterPlaces.get(t.originPlaceId);
    if (!place?.private) continue;
    const existed = before.places.some((p) => p.id === place.id);
    const owner = existed ? privatePlaceOwner(before, place.id) : (place.ownerTravelerId ?? t.id);
    if (owner !== t.id) throw errors.forbidden('That starting point belongs to another traveler');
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
    const actor = await tx.tripMember.findFirst({
      where: { tripId: input.tripId, userId: input.authorId, removedAt: null },
      select: { travelerId: true },
    });
    guardPrivateChanges(head.document as unknown as PlanDocument, next, actor?.travelerId ?? null);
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
