import type { FastifyInstance } from 'fastify';
import {
  BranchCreateSchema,
  CommitSchema,
  errors,
  MergeSchema,
  RestoreSchema,
  ScenarioApplySchema,
  ScenarioPreviewSchema,
} from '@roamtwice/contracts';
import type { Prisma } from '@roamtwice/db';
import {
  diffPlans,
  ENGINE_VERSION,
  findRepairs,
  solverProblem,
  withSolverProposal,
  threeWayMerge,
  type Perturbation,
  type PlanCommand,
  type PlanDocument,
} from '@roamtwice/domain';
import { randomUUID } from 'node:crypto';
import { idempotencyKey, requireUser, type AppDeps, accountLimit } from '../context';
import { requireMember } from '../lib/access';
import { parse } from '../lib/http';
import { repairOutcomes, revisionsCommitted, staleWrites } from '../lib/metrics';
import { evaluateFor, repairView } from '../services/evaluation';
import { withIdempotency } from '../services/idempotency';
import { emit } from '../services/outbox';
import { loadPrivateInputs, privateInputsFor, sanitizeDocFor } from '../services/privacy';
import { authorizeCommands, commitRevision, headOf, summarize } from '../services/revisions';

interface PreviewRecord {
  tripId: string;
  branchId: string;
  revision: number;
  docHash: string;
  scenario: Perturbation[];
  locks: string[];
  best: string[] | null;
  alternative: string[] | null;
  userId: string;
}

export function planRoutes(app: FastifyInstance, deps: AppDeps, kick: () => void) {
  const { db } = deps;
  const P = '/api/v1/trips/:tripId/branches/:branchId';

  app.get(`${P}`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId, branchId } = req.params as { tripId: string; branchId: string };
    const m = await requireMember(db, tripId, user.id);
    const { branch, head, doc } = await headOf(db, tripId, branchId);
    const priv = await loadPrivateInputs(db, deps.cipher, tripId);
    await db.trip
      .update({ where: { id: tripId }, data: { lastOpenedBranch: branchId } })
      .catch(() => undefined);
    return {
      branch: {
        id: branch.id,
        name: branch.name,
        kind: branch.kind,
        forkRevisionId: branch.forkRevisionId,
      },
      revision: summarize(head),
      document: sanitizeDocFor(doc, m.travelerId),
      evaluation: evaluateFor(doc, priv, m.travelerId),
      me: { travelerId: m.travelerId, role: m.role },
    };
  });

  app.post(`${P}/revisions`, async (req, reply) => {
    const user = await requireUser(deps, req);
    const { tripId, branchId } = req.params as { tripId: string; branchId: string };
    const m = await requireMember(db, tripId, user.id, 'editor');
    const body = parse(CommitSchema, req.body);
    const commands = body.commands as unknown as PlanCommand[];
    authorizeCommands(m, commands);
    try {
      const out = await withIdempotency(
        db,
        user.id,
        body.requestId ?? idempotencyKey(req),
        `commit ${branchId}`,
        body,
        async () => {
          const rev = await commitRevision(db, {
            tripId,
            branchId,
            baseRevision: body.baseRevision,
            authorId: user.id,
            message: body.message,
            commands,
          });
          revisionsCommitted.inc();
          return { status: 201, body: { revision: rev } };
        },
      );
      kick();
      return reply.status(out.status).send({ ...out.body, replayed: out.replayed });
    } catch (err) {
      if ((err as { code?: string }).code === 'stale_revision') staleWrites.inc();
      throw err;
    }
  });

  app.get(`${P}/revisions`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId, branchId } = req.params as { tripId: string; branchId: string };
    await requireMember(db, tripId, user.id);
    const q = req.query as { before?: string };
    const rows = await db.revision.findMany({
      where: { tripId, branchId, ...(q.before ? { number: { lt: Number(q.before) } } : {}) },
      orderBy: { number: 'desc' },
      take: 50,
      select: {
        id: true,
        number: true,
        branchId: true,
        parentIds: true,
        authorId: true,
        message: true,
        createdAt: true,
        docHash: true,
        changeSet: true,
      },
    });
    const authors = await db.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.authorId))] } },
      select: { id: true, name: true },
    });
    return {
      items: rows.map((r) => ({
        ...summarize(r),
        authorName: authors.find((a) => a.id === r.authorId)?.name ?? 'Unknown',
        changeTypes: (r.changeSet as { type: string }[]).map((c) => c.type),
      })),
    };
  });

  app.get('/api/v1/trips/:tripId/revisions/:revisionId', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId, revisionId } = req.params as { tripId: string; revisionId: string };
    const m = await requireMember(db, tripId, user.id);
    const rev = await db.revision.findFirst({ where: { id: revisionId, tripId } });
    if (!rev) throw errors.notFound('Revision not found');
    const priv = await loadPrivateInputs(db, deps.cipher, tripId);
    const doc = rev.document as unknown as PlanDocument;
    return {
      revision: summarize(rev),
      document: sanitizeDocFor(doc, m.travelerId),
      evaluation: evaluateFor(doc, priv, m.travelerId),
    };
  });

  /** Restore = a new revision whose document equals an earlier one. History is never rewritten. */
  app.post(`${P}/restore`, async (req, reply) => {
    const user = await requireUser(deps, req);
    const { tripId, branchId } = req.params as { tripId: string; branchId: string };
    await requireMember(db, tripId, user.id, 'editor');
    const body = parse(RestoreSchema, req.body);
    const target = await db.revision.findFirst({ where: { id: body.revisionId, tripId } });
    if (!target) throw errors.notFound('Revision not found');
    const out = await withIdempotency(
      db,
      user.id,
      body.requestId,
      `restore ${branchId}`,
      body,
      async () => {
        const rev = await commitRevision(db, {
          tripId,
          branchId,
          baseRevision: body.baseRevision,
          authorId: user.id,
          message: `Restored revision ${target.number}`,
          document: target.document as unknown as PlanDocument,
        });
        return { status: 201, body: { revision: rev } };
      },
    );
    kick();
    return reply.status(out.status).send(out.body);
  });

  app.post('/api/v1/trips/:tripId/branches', async (req, reply) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id, 'editor');
    const body = parse(BranchCreateSchema, req.body);
    const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
    const from = body.fromRevisionId
      ? await db.revision.findFirst({ where: { id: body.fromRevisionId, tripId } })
      : (
          await headOf(
            db,
            tripId,
            trip.lastOpenedBranch ??
              (await db.branch.findFirstOrThrow({ where: { tripId, kind: 'main' } })).id,
          )
        ).head;
    if (!from) throw errors.notFound('Revision not found');
    const created = await db.$transaction(async (tx) => {
      const exists = await tx.branch.findFirst({ where: { tripId, name: body.name } });
      if (exists) throw errors.conflict('A branch with this name already exists');
      const branch = await tx.branch.create({
        data: {
          tripId,
          name: body.name,
          kind: body.kind,
          createdById: user.id,
          forkRevisionId: from.id,
        },
      });
      const rev = await tx.revision.create({
        data: {
          tripId,
          branchId: branch.id,
          number: 1,
          parentIds: [from.id],
          authorId: user.id,
          document: from.document as Prisma.InputJsonValue,
          changeSet: [{ type: 'branch.create' }],
          message: `Branched “${body.name}” from revision ${from.number}`,
          engineVersion: ENGINE_VERSION,
          docHash: from.docHash,
        },
      });
      await tx.branch.update({ where: { id: branch.id }, data: { headRevisionId: rev.id } });
      await emit(
        tx,
        tripId,
        'revision.committed',
        { branchId: branch.id, revision: 1, revisionId: rev.id, created: true },
        { branchId: branch.id, revision: 1 },
      );
      return { branchId: branch.id, revisionId: rev.id };
    });
    kick();
    return reply.status(201).send(created);
  });

  app.delete('/api/v1/trips/:tripId/branches/:branchId', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId, branchId } = req.params as { tripId: string; branchId: string };
    await requireMember(db, tripId, user.id, 'organizer');
    const b = await db.branch.findFirst({ where: { id: branchId, tripId } });
    if (!b) throw errors.notFound('Branch not found');
    if (b.kind === 'main') throw errors.conflict('The main plan cannot be archived');
    await db.branch.update({ where: { id: branchId }, data: { archivedAt: new Date() } });
    return { archived: true };
  });

  /** Compare two revisions (any branches of the same trip). */
  app.get('/api/v1/trips/:tripId/compare', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    const m = await requireMember(db, tripId, user.id);
    const { a, b } = req.query as { a?: string; b?: string };
    const [ra, rb] = await Promise.all([
      db.revision.findFirst({ where: { id: a, tripId } }),
      db.revision.findFirst({ where: { id: b, tripId } }),
    ]);
    if (!ra || !rb) throw errors.notFound('Revision not found');
    const priv = await loadPrivateInputs(db, deps.cipher, tripId);
    const da = ra.document as unknown as PlanDocument;
    const dbb = rb.document as unknown as PlanDocument;
    return {
      a: {
        revision: summarize(ra),
        document: sanitizeDocFor(da, m.travelerId),
        evaluation: evaluateFor(da, priv, m.travelerId),
      },
      b: {
        revision: summarize(rb),
        document: sanitizeDocFor(dbb, m.travelerId),
        evaluation: evaluateFor(dbb, priv, m.travelerId),
      },
      changes: diffPlans(da, dbb),
    };
  });

  async function mergeInputs(tripId: string, sourceBranchId: string, targetBranchId: string) {
    const src = await headOf(db, tripId, sourceBranchId);
    const tgt = await headOf(db, tripId, targetBranchId);
    // Common ancestor: walk parents from source back to a revision in the target's ancestry (bounded).
    const ancestry = async (startId: string) => {
      const seen = new Map<
        string,
        {
          id: string;
          number: number;
          branchId: string;
          parentIds: string[];
          document: unknown;
          createdAt: Date;
        }
      >();
      let frontier = [startId];
      for (let depth = 0; depth < 500 && frontier.length; depth++) {
        const rows = await db.revision.findMany({
          where: { id: { in: frontier }, tripId },
          select: {
            id: true,
            number: true,
            branchId: true,
            parentIds: true,
            document: true,
            createdAt: true,
          },
        });
        frontier = [];
        for (const r of rows) {
          if (seen.has(r.id)) continue;
          seen.set(r.id, r);
          frontier.push(...r.parentIds);
        }
      }
      return seen;
    };
    const [sa, ta] = await Promise.all([ancestry(src.head.id), ancestry(tgt.head.id)]);
    const common = [...sa.values()]
      .filter((r) => ta.has(r.id))
      .sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime())[0];
    if (!common) throw errors.conflict('These branches share no common ancestor');
    return { src, tgt, base: common.document as PlanDocument, baseId: common.id };
  }

  app.post('/api/v1/trips/:tripId/merge/preview', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    const m = await requireMember(db, tripId, user.id, 'editor');
    const body = parse(MergeSchema, req.body);
    const { src, tgt, base, baseId } = await mergeInputs(
      tripId,
      body.sourceBranchId,
      body.targetBranchId,
    );
    const result = threeWayMerge(base, tgt.doc, src.doc, body.resolutions);
    const priv = await loadPrivateInputs(db, deps.cipher, tripId);
    return {
      baseRevisionId: baseId,
      targetHead: tgt.head.number,
      sourceHead: src.head.number,
      conflicts: result.conflicts,
      changes: diffPlans(tgt.doc, result.merged),
      evaluation: evaluateFor(result.merged, priv, m.travelerId),
      document: sanitizeDocFor(result.merged, m.travelerId),
    };
  });

  app.post('/api/v1/trips/:tripId/merge', async (req, reply) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id, 'editor');
    const body = parse(MergeSchema, req.body);
    const out = await withIdempotency(db, user.id, body.requestId, 'merge', body, async () => {
      const { src, tgt, base } = await mergeInputs(
        tripId,
        body.sourceBranchId,
        body.targetBranchId,
      );
      const result = threeWayMerge(base, tgt.doc, src.doc, body.resolutions);
      if (result.conflicts.length)
        throw errors.conflict(`${result.conflicts.length} conflict(s) need a resolution`, {
          conflicts: result.conflicts.map((c) => c.id),
        });
      const rev = await commitRevision(db, {
        tripId,
        branchId: body.targetBranchId,
        baseRevision: body.baseRevision ?? tgt.head.number,
        authorId: user.id,
        message: `Merged changes from another branch`,
        document: result.merged,
        extraParentIds: [src.head.id],
      });
      return { status: 201, body: { revision: rev } };
    });
    kick();
    return reply.status(out.status).send(out.body);
  });

  // ───────── What-if scenarios (F03): preview is read-only; apply is a separate authorised write.
  app.post(
    `${P}/scenarios/preview`,
    { config: { rateLimit: accountLimit(deps, 120, '1 minute') } },
    async (req) => {
      const user = await requireUser(deps, req);
      const { tripId, branchId } = req.params as { tripId: string; branchId: string };
      const m = await requireMember(db, tripId, user.id);
      const body = parse(ScenarioPreviewSchema, req.body);
      const { head, doc } = await headOf(db, tripId, branchId);
      if (head.number !== body.baseRevision)
        throw errors.stale({ headRevision: head.number, headRevisionId: head.id, branchId });
      const priv = await loadPrivateInputs(db, deps.cipher, tripId);
      // Other travelers' ceilings at ₹1,000 resolution: repeated previews reveal no more than that.
      const applied = privateInputsFor(priv, m.travelerId);
      const repairReq = {
        scenario: limitBudgetProbes(body.scenario as Perturbation[], m.travelerId),
        locks: body.locks,
        deadlineMs: 2000,
      };
      let outcome = findRepairs(doc, applied, repairReq);
      // Large searches the engine could not finish exhaustively may ask the optional solver.
      // Its proposal is adopted only if the engine confirms it is feasible and better.
      let solver: { used: boolean; adopted?: boolean; reason: string } | undefined;
      if (!outcome.exhaustive && outcome.status !== 'not_needed' && deps.optimizer) {
        try {
          const r = await deps.optimizer.solve(solverProblem(doc, applied, repairReq));
          if (r.lever_ids.length) {
            const w = withSolverProposal(doc, applied, repairReq, outcome, r.lever_ids);
            outcome = w.outcome;
            solver = { used: true, adopted: w.adopted, reason: w.reason };
          } else solver = { used: true, adopted: false, reason: `solver: ${r.status}` };
        } catch (err) {
          req.log.warn({ err: (err as Error).message }, 'optimizer unavailable');
          solver = { used: false, reason: 'optimizer unavailable; engine result shown' };
        }
      }
      repairOutcomes.inc({ status: outcome.status });
      const previewId = randomUUID();
      const record: PreviewRecord = {
        tripId,
        branchId,
        revision: head.number,
        docHash: head.docHash,
        scenario: repairReq.scenario,
        locks: body.locks,
        best: outcome.best ? [...outcome.best.leverIds] : null,
        alternative: outcome.alternative ? [...outcome.alternative.leverIds] : null,
        userId: user.id,
      };
      await deps.redis.set(`preview:${previewId}`, JSON.stringify(record), 'EX', 1800);
      return {
        previewId,
        inputRevision: head.number,
        evidenceAt: head.createdAt.toISOString(),
        ...(solver ? { solver } : {}),
        ...repairView(outcome, m.travelerId, priv),
      };
    },
  );

  app.post(`${P}/scenarios/apply`, async (req, reply) => {
    const user = await requireUser(deps, req);
    const { tripId, branchId } = req.params as { tripId: string; branchId: string };
    await requireMember(db, tripId, user.id, 'editor');
    const body = parse(ScenarioApplySchema, req.body);
    const raw = await deps.redis.get(`preview:${body.previewId}`);
    if (!raw) throw errors.gone('This preview expired. Run the scenario again.');
    const rec = JSON.parse(raw) as PreviewRecord;
    if (rec.tripId !== tripId || rec.branchId !== branchId)
      throw errors.notFound('Preview not found');
    if (rec.revision !== body.baseRevision)
      throw errors.stale({
        headRevision: rec.revision,
        branchId,
        note: 'Preview was computed for another revision',
      });
    const leverIds = body.candidate === 'best' ? rec.best : rec.alternative;
    if (!leverIds?.length) throw errors.conflict('This preview has no such repair to apply');
    const out = await withIdempotency(
      db,
      user.id,
      body.requestId ?? idempotencyKey(req),
      `apply ${branchId}`,
      body,
      async () => {
        const rev = await commitRevision(db, {
          tripId,
          branchId,
          baseRevision: body.baseRevision,
          authorId: user.id,
          message: `Applied repair: ${leverIds.join(', ')}`,
          commands: [{ type: 'repair.apply', leverIds, scenario: rec.scenario }],
        });
        return { status: 201, body: { revision: rev, appliedLeverIds: leverIds } };
      },
    );
    kick();
    return reply.status(out.status).send(out.body);
  });
}

/** Budget what-ifs move in ₹250 steps, the step the what-if slider uses. */
const BUDGET_STEP_MINOR = 25_000;

/**
 * Repeated previews must not reveal another traveler's private ceiling (F04). Cutting one
 * traveler's budget is only allowed for your own; group-wide cuts are rounded to ₹250 steps so
 * a binary search cannot pin a ceiling to the rupee.
 */
export function limitBudgetProbes(scenario: Perturbation[], travelerId: string): Perturbation[] {
  return scenario.map((p) => {
    if (p.type !== 'budget.reduce') return p;
    if (p.participantId && p.participantId !== travelerId)
      throw errors.forbidden('You can only test a smaller budget for yourself or the whole group');
    return {
      ...p,
      amountMinor: Math.floor(p.amountMinor / BUDGET_STEP_MINOR) * BUDGET_STEP_MINOR,
    };
  });
}
