import type { FastifyInstance } from 'fastify';
import {
  ApprovalSchema,
  CommentCreateSchema,
  errors,
  FinalizeSchema,
  VoteSchema,
} from '@roamtwice/contracts';
import { evaluate } from '@roamtwice/domain';
import { requireUser, type AppDeps, accountLimit } from '../context';
import { atLeast, requireMember } from '../lib/access';
import { parse } from '../lib/http';
import { emit } from '../services/outbox';
import { loadPrivateInputs, privateInputsFor } from '../services/privacy';
import { headOf } from '../services/revisions';

export function collabRoutes(app: FastifyInstance, deps: AppDeps, kick: () => void) {
  const { db } = deps;
  const T = '/api/v1/trips/:tripId';

  app.get(`${T}/comments`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const rows = await db.comment.findMany({
      where: { tripId, deletedAt: null },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    const authors = await db.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.authorId))] } },
      select: { id: true, name: true },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        body: r.body,
        branchId: r.branchId,
        anchorEventId: r.anchorEventId,
        kind: r.kind,
        authorName: authors.find((a) => a.id === r.authorId)?.name ?? 'Deleted traveler',
        mine: r.authorId === user.id,
        createdAt: r.createdAt.toISOString(),
        resolvedAt: r.resolvedAt?.toISOString() ?? null,
      })),
    };
  });

  app.post(
    `${T}/comments`,
    { config: { rateLimit: accountLimit(deps, 60, '1 minute') } },
    async (req, reply) => {
      const user = await requireUser(deps, req);
      const { tripId } = req.params as { tripId: string };
      await requireMember(db, tripId, user.id, 'editor');
      const body = parse(CommentCreateSchema, req.body);
      const c = await db.$transaction(async (tx) => {
        const c = await tx.comment.create({
          data: {
            tripId,
            authorId: user.id,
            body: body.body,
            branchId: body.branchId,
            anchorEventId: body.anchorEventId,
            kind: body.kind,
          },
        });
        await emit(tx, tripId, 'comment.created', {
          commentId: c.id,
          anchorEventId: c.anchorEventId,
          kind: c.kind,
        });
        return c;
      });
      kick();
      return reply.status(201).send({ id: c.id });
    },
  );

  app.post(`${T}/comments/:commentId/resolve`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId, commentId } = req.params as { tripId: string; commentId: string };
    await requireMember(db, tripId, user.id, 'editor');
    await db.$transaction(async (tx) => {
      const r = await tx.comment.updateMany({
        where: { id: commentId, tripId, resolvedAt: null },
        data: { resolvedAt: new Date(), resolvedById: user.id },
      });
      if (r.count) await emit(tx, tripId, 'comment.resolved', { commentId });
    });
    kick();
    return { resolved: true };
  });

  app.delete(`${T}/comments/:commentId`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId, commentId } = req.params as { tripId: string; commentId: string };
    const m = await requireMember(db, tripId, user.id);
    const c = await db.comment.findFirst({ where: { id: commentId, tripId } });
    if (!c) throw errors.notFound();
    if (c.authorId !== user.id && !atLeast(m.role, 'organizer')) throw errors.forbidden();
    await db.comment.update({
      where: { id: commentId },
      data: { deletedAt: new Date(), body: '' },
    });
    return { deleted: true };
  });

  // Votes: members (editor+) only; bound to the revision reviewed.
  app.post(`${T}/votes`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id, 'editor');
    const body = parse(VoteSchema, req.body);
    // The subject must belong to this trip: a branch, or a proposal of the matching kind.
    const exists =
      body.subjectType === 'branch'
        ? await db.branch.count({ where: { id: body.subjectId, tripId, archivedAt: null } })
        : await db.comment.count({
            where: {
              id: body.subjectId,
              tripId,
              deletedAt: null,
              kind: body.subjectType === 'destination' ? 'destination' : 'activity',
            },
          });
    if (!exists) throw errors.notFound();
    let revisionId = body.revisionId;
    if (body.subjectType === 'branch') {
      // Bind the vote to the version reviewed; the client must say which one it saw.
      const head = await headOf(db, tripId, body.subjectId);
      if (body.revisionId && body.revisionId !== head.head.id)
        throw errors.stale({
          headRevision: head.head.number,
          headRevisionId: head.head.id,
          branchId: body.subjectId,
          note: 'You reviewed an older version',
        });
      revisionId = head.head.id;
    }
    await db.$transaction(async (tx) => {
      await tx.vote.upsert({
        where: {
          tripId_subjectType_subjectId_userId: {
            tripId,
            subjectType: body.subjectType,
            subjectId: body.subjectId,
            userId: user.id,
          },
        },
        create: {
          tripId,
          subjectType: body.subjectType,
          subjectId: body.subjectId,
          revisionId,
          userId: user.id,
          value: body.value,
        },
        update: { value: body.value, revisionId },
      });
      await emit(tx, tripId, 'vote.cast', {
        subjectType: body.subjectType,
        subjectId: body.subjectId,
      });
    });
    kick();
    return { voted: true };
  });

  app.get(`${T}/votes`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const [votes, voters, branches] = await Promise.all([
      db.vote.findMany({ where: { tripId } }),
      db.tripMember.count({ where: { tripId, removedAt: null, role: { not: 'viewer' } } }),
      db.branch.findMany({ where: { tripId }, select: { id: true, headRevisionId: true } }),
    ]);
    const headOfBranch = new Map(branches.map((b) => [b.id, b.headRevisionId]));
    const tally = new Map<
      string,
      {
        subjectType: string;
        subjectId: string;
        up: number;
        down: number;
        neutral: number;
        stale: number;
        mine: number | null;
      }
    >();
    for (const v of votes) {
      const k = `${v.subjectType}:${v.subjectId}`;
      const t = tally.get(k) ?? {
        subjectType: v.subjectType,
        subjectId: v.subjectId,
        up: 0,
        down: 0,
        neutral: 0,
        stale: 0,
        mine: null,
      };
      // A branch vote counts only for the revision it was cast on; after a change it is stale.
      if (v.subjectType === 'branch' && v.revisionId !== headOfBranch.get(v.subjectId)) {
        t.stale++;
        tally.set(k, t);
        continue;
      }
      if (v.value > 0) t.up++;
      else if (v.value < 0) t.down++;
      else t.neutral++;
      if (v.userId === user.id) t.mine = v.value;
      tally.set(k, t);
    }
    return {
      eligibleVoters: voters,
      items: [...tally.values()].map((t) => ({
        ...t,
        pending: voters - t.up - t.down - t.neutral,
      })),
    };
  });

  app.post(`${T}/approvals`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id, 'editor');
    const body = parse(ApprovalSchema, req.body);
    const { head } = await headOf(db, tripId, body.branchId);
    if (head.id !== body.revisionId)
      throw errors.stale({
        headRevision: head.number,
        headRevisionId: head.id,
        branchId: body.branchId,
        note: 'You reviewed an older version',
      });
    await db.$transaction(async (tx) => {
      await tx.approval.updateMany({
        where: { tripId, branchId: body.branchId, userId: user.id, invalidatedAt: null },
        data: { invalidatedAt: new Date(), reason: 'superseded' },
      });
      await tx.approval.create({
        data: { tripId, branchId: body.branchId, revisionId: body.revisionId, userId: user.id },
      });
      await emit(tx, tripId, 'approval.changed', {
        branchId: body.branchId,
        revisionId: body.revisionId,
      });
    });
    kick();
    return { approved: true, revision: head.number };
  });

  app.get(`${T}/approvals`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const rows = await db.approval.findMany({
      where: { tripId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    const names = await db.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.userId))] } },
      select: { id: true, name: true },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        branchId: r.branchId,
        revisionId: r.revisionId,
        name: names.find((n) => n.id === r.userId)?.name ?? 'Deleted traveler',
        valid: !r.invalidatedAt,
        reason: r.reason,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  });

  /** Finalise an exact revision. Stale approvals never count; hard conflicts need explicit acknowledgement. */
  app.post(`${T}/finalize`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id, 'organizer');
    const body = parse(FinalizeSchema, req.body);
    const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
    if (trip.finalApproverId && trip.finalApproverId !== user.id) {
      // The named approver makes the call while they are still an organizer on the trip (only the
      // owner can change their role or remove them).
      const named = await db.tripMember.findFirst({
        where: { tripId, userId: trip.finalApproverId, removedAt: null },
        include: { user: { select: { name: true } } },
      });
      if (named && atLeast(named.role, 'organizer'))
        throw errors.forbidden(`${named.user.name} is this trip's final approver`);
    }
    const { head, doc } = await headOf(db, tripId, body.branchId);
    if (head.id !== body.revisionId)
      throw errors.stale({
        headRevision: head.number,
        headRevisionId: head.id,
        branchId: body.branchId,
        note: 'The plan changed after it was reviewed',
      });
    const approvals = await db.approval.findMany({
      where: { tripId, branchId: body.branchId, revisionId: head.id, invalidatedAt: null },
    });
    const voters = await db.tripMember.findMany({
      where: { tripId, removedAt: null, role: { not: 'viewer' } },
      select: { userId: true },
    });
    // Only approvals from people who can still vote count (removed or demoted members do not).
    const eligible = new Set(voters.map((v) => v.userId));
    const approvers = new Set(approvals.map((a) => a.userId).filter((id) => eligible.has(id)));
    approvers.add(user.id);
    const needed =
      trip.decisionRule === 'unanimous'
        ? voters.length
        : trip.decisionRule === 'majority_then_organizer'
          ? Math.floor(voters.length / 2) + 1
          : 1;
    if (approvers.size < needed)
      throw errors.conflict(
        `This trip's rule needs ${needed} approvals of revision ${head.number}; ${approvers.size} so far`,
        { needed, have: approvers.size },
      );
    const me = await requireMember(db, tripId, user.id);
    const priv = privateInputsFor(await loadPrivateInputs(db, deps.cipher, tripId), me.travelerId);
    const result = evaluate(doc, priv);
    const hard = result.issues.filter((i) => i.severity === 'hard').length;
    if (hard && !body.acknowledgeRisks)
      throw errors.conflict(
        `The plan still has ${hard} hard conflict(s). Repair them or acknowledge the risk explicitly.`,
        { hardIssues: hard },
      );
    await db.$transaction(async (tx) => {
      await tx.trip.update({
        where: { id: tripId },
        data: { status: 'approved', finalBranchId: body.branchId, finalRevisionId: head.id },
      });
      await tx.auditEvent.create({
        data: {
          actorId: user.id,
          tripId,
          action: 'trip.finalize',
          target: head.id,
          detail: {
            revision: head.number,
            approvals: approvers.size,
            hardIssues: hard,
            acknowledged: body.acknowledgeRisks,
          },
        },
      });
      await emit(tx, tripId, 'approval.changed', {
        finalized: true,
        branchId: body.branchId,
        revisionId: head.id,
      });
    });
    kick();
    return {
      finalized: true,
      revision: head.number,
      unresolvedRisks: result.issues.filter((i) => i.severity !== 'soft').length,
    };
  });

  app.post(`${T}/status`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id, 'organizer');
    const { status } = (req.body ?? {}) as { status?: 'active' | 'completed' | 'planning' };
    if (!status || !['active', 'completed', 'planning'].includes(status))
      throw errors.badRequest('Unknown status');
    await db.trip.update({ where: { id: tripId }, data: { status } });
    return { status };
  });
}
