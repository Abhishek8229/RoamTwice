import type { FastifyInstance } from 'fastify';
import { errors, StressRequestSchema } from '@roamtwice/contracts';
import type { Prisma } from '@roamtwice/db';
import { hashOf } from '@roamtwice/domain';
import { requireUser, type AppDeps, accountLimit } from '../context';
import { requireMember } from '../lib/access';
import { parse } from '../lib/http';
import { headOf } from '../services/revisions';

/** Job admission (F09 stress runs, ops round-trip). Results are bound to the frozen revision. */
export function jobRoutes(app: FastifyInstance, deps: AppDeps, _kick: () => void) {
  const { db } = deps;

  app.post(
    '/api/v1/trips/:tripId/branches/:branchId/stress',
    { config: { rateLimit: accountLimit(deps, 10, '1 minute') } },
    async (req, reply) => {
      const user = await requireUser(deps, req);
      const { tripId, branchId } = req.params as { tripId: string; branchId: string };
      await requireMember(db, tripId, user.id, 'editor');
      const body = parse(StressRequestSchema, req.body);
      const { head } = await headOf(db, tripId, branchId);
      if (head.number !== body.baseRevision)
        throw errors.stale({ headRevision: head.number, headRevisionId: head.id, branchId });
      const running = await db.stressRun.count({
        where: { createdBy: user.id, status: { in: ['queued', 'running'] } },
      });
      if (running >= 3) throw errors.rateLimited(30);
      const config = { seed: body.seed, runs: body.runs, repair: body.repair, preset: body.preset };
      const run = await db.stressRun.create({
        data: {
          tripId,
          branchId,
          revisionId: head.id,
          config: config as Prisma.InputJsonValue,
          inputHash: hashOf({ doc: head.docHash, config }),
          createdBy: user.id,
          expiresAt: new Date(Date.now() + 14 * 864e5),
        },
      });
      await deps.queues.simulation.add(
        'stress',
        { runId: run.id },
        {
          jobId: run.id,
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: 1000,
          removeOnFail: 1000,
        },
      );
      return reply.status(202).send({ runId: run.id, status: run.status });
    },
  );

  app.get('/api/v1/trips/:tripId/stress', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const rows = await db.stressRun.findMany({
      where: { tripId },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    return { items: rows.map(view) };
  });

  app.get('/api/v1/trips/:tripId/stress/:runId', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId, runId } = req.params as { tripId: string; runId: string };
    await requireMember(db, tripId, user.id);
    const run = await db.stressRun.findFirst({ where: { id: runId, tripId } });
    if (!run) throw errors.notFound('Run not found');
    return { run: view(run) };
  });

  app.post('/api/v1/trips/:tripId/stress/:runId/cancel', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId, runId } = req.params as { tripId: string; runId: string };
    await requireMember(db, tripId, user.id, 'editor');
    const run = await db.stressRun.findFirst({ where: { id: runId, tripId } });
    if (!run) throw errors.notFound('Run not found');
    if (run.status === 'queued' || run.status === 'running') {
      await deps.redis.set(`cancel:${runId}`, '1', 'EX', 3600);
      const job = await deps.queues.simulation.getJob(runId);
      if (job && (await job.getState()) === 'waiting') await job.remove().catch(() => undefined);
      await db.stressRun.updateMany({
        where: { id: runId, status: 'queued' },
        data: { status: 'cancelled', finishedAt: new Date() },
      });
    }
    return { cancelling: true };
  });

  // Ops round-trip used by the Stage 1 health journey and the worker smoke test.
  app.post(
    '/api/v1/ops/echo',
    { config: { rateLimit: accountLimit(deps, 30, '1 minute') } },
    async (req, reply) => {
      const user = await requireUser(deps, req);
      const job = await deps.queues.ops.add(
        'echo',
        { userId: user.id, at: Date.now() },
        { removeOnComplete: 100, removeOnFail: 100 },
      );
      await db.jobRecord.create({
        data: { id: String(job.id), queue: 'ops', name: 'echo', ownerId: user.id },
      });
      return reply.status(202).send({ jobId: job.id });
    },
  );

  app.get('/api/v1/jobs/:jobId', async (req) => {
    const user = await requireUser(deps, req);
    const { jobId } = req.params as { jobId: string };
    const rec = await db.jobRecord.findUnique({ where: { id: jobId } });
    if (!rec || rec.ownerId !== user.id) throw errors.notFound('Job not found');
    return {
      job: {
        id: rec.id,
        name: rec.name,
        status: rec.status,
        attempts: rec.attempts,
        result: rec.result,
        error: rec.error,
      },
    };
  });
}

function view(r: {
  id: string;
  branchId: string;
  revisionId: string;
  config: unknown;
  status: string;
  progress: number;
  summary: unknown;
  error: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}) {
  return {
    id: r.id,
    branchId: r.branchId,
    revisionId: r.revisionId,
    config: r.config,
    status: r.status,
    progress: r.progress,
    summary: r.summary,
    error: r.error,
    createdAt: r.createdAt.toISOString(),
    startedAt: r.startedAt?.toISOString() ?? null,
    finishedAt: r.finishedAt?.toISOString() ?? null,
  };
}
