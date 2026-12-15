import { config } from 'dotenv';
import { resolve } from 'node:path';
import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import pino from 'pino';
import { createDb, type Prisma } from '@roamtwice/db';
import { major, type PlanDocument, type PrivateInputs } from '@roamtwice/domain';
import { defaultShocks, runStressAsync, type Shock } from '@roamtwice/simulation';
import { createDecipheriv } from 'node:crypto';
import { createServer } from 'node:http';
import type { Story } from '@roamtwice/story';
import { renderVideo, s3FromEnv, upload } from './render';

config({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

const log = pino({ level: process.env.LOG_LEVEL ?? 'info', base: { service: 'roamtwice-worker' } });
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:26379';
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
const KEY = Buffer.from(process.env.APP_ENCRYPTION_KEY ?? '', 'base64');
if (KEY.length !== 32) throw new Error('APP_ENCRYPTION_KEY must be 32 bytes, base64');

const db = createDb({ url: DATABASE_URL, max: 5, applicationName: 'roamtwice-worker' });
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });
const connection = { url: REDIS_URL };

function decrypt(token: string): string {
  const [, iv, tag, ct] = token.split('.');
  const d = createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv!, 'base64url'));
  d.setAuthTag(Buffer.from(tag!, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct!, 'base64url')), d.final()]).toString('utf8');
}

async function privateInputs(tripId: string): Promise<PrivateInputs> {
  const rows = await db.privateInput.findMany({
    where: { tripId },
    select: { travelerId: true, budgetCipher: true, currency: true },
  });
  return {
    budgets: Object.fromEntries(
      rows
        .filter((r) => r.budgetCipher)
        .map((r) => [
          r.travelerId,
          { amountMinor: Number(decrypt(r.budgetCipher!)), currency: r.currency },
        ]),
    ),
  };
}

function publishProgress(tripId: string, runId: string, progress: number, status: string) {
  const env = {
    v: 1,
    id: `job-${runId}-${progress}`,
    name: 'job.progress',
    tripId,
    at: new Date().toISOString(),
    payload: { runId, progress, status },
  };
  void redis.publish(`ephemeral:${tripId}`, JSON.stringify({ ...env, origin: 'worker' }));
}

/** F09: large stress jobs. The base revision and evidence are frozen by the run record. */
async function stressJob(job: Job<{ runId: string }>) {
  const run = await db.stressRun.findUnique({ where: { id: job.data.runId } });
  if (!run) return { skipped: 'missing' };
  if (run.status === 'completed' || run.status === 'cancelled') return { skipped: run.status };
  const rev = await db.revision.findUnique({ where: { id: run.revisionId } });
  if (!rev) throw new Error('Revision missing');
  const doc = rev.document as unknown as PlanDocument;
  const cfg = run.config as { seed: number; runs: number; repair: boolean; preset: string };
  let priv = await privateInputs(run.tripId);
  if (Object.keys(priv.budgets).length === 0 && doc.sample)
    priv = { budgets: Object.fromEntries(doc.travelers.map((t) => [t.id, major(8000)])) };
  const shocks: Shock[] =
    cfg.preset === 'none'
      ? []
      : cfg.preset === 'late-start-90'
        ? [
            {
              id: 'late-start-90',
              kind: 'day_delay',
              dayId: doc.days[doc.days.length - 1]!.id,
              probability: 1,
              minutes: { type: 'fixed', value: 90 },
              source: 'Preset: last day starts 90 minutes late',
            },
          ]
        : defaultShocks(doc);
  await db.stressRun.update({
    where: { id: run.id },
    data: { status: 'running', startedAt: new Date(), progress: 0 },
  });
  const started = Date.now();
  let lastWrite = 0;
  const { summary, timedOut } = await runStressAsync(
    doc,
    priv,
    { seed: cfg.seed, runs: cfg.runs, shocks, repair: cfg.repair },
    {
      chunk: 50,
      deadlineMs: 120_000,
      isCancelled: async () => (await redis.get(`cancel:${run.id}`)) === '1',
      onProgress: async (done, total) => {
        const pct = Math.round((done / Math.max(1, total)) * 100);
        if (Date.now() - lastWrite > 250 || done === total) {
          lastWrite = Date.now();
          publishProgress(run.tripId, run.id, pct, 'running');
          await db.stressRun.update({ where: { id: run.id }, data: { progress: pct } });
          await job.updateProgress(pct);
        }
      },
    },
  );
  const cancelled = summary.cancelled && !timedOut;
  const ms = Date.now() - started;
  await db.stressRun.update({
    where: { id: run.id },
    data: {
      status: cancelled ? 'cancelled' : timedOut ? 'failed' : 'completed',
      error: timedOut ? 'Timed out after 120 s; partial results kept' : null,
      progress:
        summary.completed === summary.requested
          ? 100
          : Math.round((summary.completed / Math.max(1, summary.requested)) * 100),
      finishedAt: new Date(),
      summary: {
        ...summary,
        computeMs: ms,
        queueDelayMs: run.startedAt ? 0 : started - run.createdAt.getTime(),
      } as unknown as Prisma.InputJsonValue,
    },
  });
  publishProgress(run.tripId, run.id, 100, cancelled ? 'cancelled' : 'completed');
  log.info({ runId: run.id, runs: summary.completed, ms }, 'stress run finished');
  return { completed: summary.completed, ms };
}

const simulation = new Worker(
  'simulation',
  async (job) => {
    try {
      return await stressJob(job as Job<{ runId: string }>);
    } catch (err) {
      await db.stressRun
        .update({
          where: { id: (job.data as { runId: string }).runId },
          data: {
            status: job.attemptsMade + 1 >= (job.opts.attempts ?? 1) ? 'failed' : 'queued',
            error: (err as Error).message.slice(0, 500),
          },
        })
        .catch(() => undefined);
      throw err;
    }
  },
  { connection, concurrency: 2, lockDuration: 60_000 },
);

const ops = new Worker(
  'ops',
  async (job) => {
    if (job.name === 'echo') {
      const result = {
        echoedAt: Date.now(),
        queuedAt: job.data.at,
        latencyMs: Date.now() - job.data.at,
      };
      await db.jobRecord
        .update({
          where: { id: String(job.id) },
          data: { status: 'completed', attempts: job.attemptsMade + 1, result },
        })
        .catch(() => undefined);
      return result;
    }
    if (job.name === 'purge') return purge();
    return null;
  },
  { connection, concurrency: 4 },
);

/** Retention: expire heavy transient data and stale guest drafts. */
async function purge() {
  const now = new Date();
  const [drafts, runs, idem, grants] = await Promise.all([
    db.guestDraft.deleteMany({ where: { expiresAt: { lt: now } } }),
    db.stressRun.updateMany({
      where: { expiresAt: { lt: now }, summary: { not: undefined } },
      data: { summary: undefined },
    }),
    db.idempotencyRecord.deleteMany({
      where: { createdAt: { lt: new Date(Date.now() - 7 * 864e5) } },
    }),
    db.locationGrant.updateMany({
      where: { expiresAt: { lt: now }, lastLat: { not: null } },
      data: { lastLat: null, lastLng: null },
    }),
  ]);
  const out = {
    drafts: drafts.count,
    runs: runs.count,
    idempotency: idem.count,
    grants: grants.count,
  };
  log.info(out, 'retention purge');
  return out;
}

/** F11: asynchronous, cancellable, retryable recap video renders. Heavy work isolated in its own queue. */
const s3 = s3FromEnv();
const BUCKET = process.env.S3_BUCKET ?? 'roamtwice-private';
const render = new Worker(
  'render',
  async (job) => {
    const { recapId } = job.data as { recapId: string };
    const recap = await db.recap.findUnique({ where: { id: recapId } });
    if (!recap || recap.renderState === 'cancelled') return { skipped: true };
    const story = recap.story as unknown as Story;
    const photoIds = story.slides
      .filter((s) => s.kind === 'photo' && s.include && s.photoId)
      .map((s) => s.photoId!);
    // Only the recap owner's own, validated photos can be rendered.
    const uploads = await db.upload.findMany({
      where: {
        id: { in: photoIds },
        ownerId: recap.ownerId,
        status: 'ready',
        purpose: 'photo',
        deletedAt: null,
      },
    });
    await db.recap.update({
      where: { id: recapId },
      data: { renderState: 'rendering', progress: 0, renderError: null },
    });
    try {
      const out = await renderVideo(
        { story, photoKeys: Object.fromEntries(uploads.map((u) => [u.id, u.objectKey])) },
        {
          s3,
          bucket: BUCKET,
          onProgress: async (pct) => {
            await db.recap.update({ where: { id: recapId }, data: { progress: pct } });
            publishProgress(recap.tripId, recapId, pct, 'rendering');
          },
          isCancelled: async () => (await redis.get(`cancel:render:${recapId}`)) === '1',
        },
      );
      const key = `renders/${recapId}.mp4`;
      await upload(s3, BUCKET, key, out.bytes);
      await db.recap.update({
        where: { id: recapId },
        data: {
          renderState: 'ready',
          progress: 100,
          renderKey: key,
          expiresAt: new Date(Date.now() + 30 * 864e5),
        },
      });
      publishProgress(recap.tripId, recapId, 100, 'ready');
      log.info(
        { recapId, frames: out.frames, ms: out.ms, bytes: out.bytes.length },
        'recap rendered',
      );
      return { frames: out.frames, ms: out.ms };
    } catch (err) {
      const cancelled = (err as Error).message === 'cancelled';
      const final = cancelled || job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
      await db.recap.update({
        where: { id: recapId },
        data: {
          renderState: cancelled ? 'cancelled' : final ? 'failed' : 'queued',
          renderError: cancelled ? null : (err as Error).message.slice(0, 300),
        },
      });
      if (cancelled) return { cancelled: true };
      throw err;
    }
  },
  {
    connection,
    concurrency: Number(process.env.RENDER_MAX_CONCURRENCY ?? 1),
    lockDuration: 120_000,
  },
);
const opsQueue = new Queue('ops', { connection });
await opsQueue.upsertJobScheduler('purge-hourly', { every: 3600_000 }, { name: 'purge', data: {} });

for (const w of [simulation, ops, render]) {
  w.on('failed', (job, err) =>
    log.warn(
      { queue: w.name, jobId: job?.id, attempts: job?.attemptsMade, err: err.message },
      'job failed',
    ),
  );
  w.on('error', (err) => log.error({ queue: w.name, err: err.message }, 'worker error'));
}
log.info('worker started');

/**
 * Liveness/readiness for container orchestrators. `/healthz/live` answers while the event loop runs;
 * `/healthz/ready` also checks Redis, Postgres and that every queue consumer is running.
 * Bound to WORKER_HEALTH_PORT (default 4100); set it to 0 to disable.
 */
const HEALTH_PORT = Number(process.env.WORKER_HEALTH_PORT ?? 4100);
const health =
  HEALTH_PORT > 0
    ? createServer((req, res) => {
        const send = (code: number, body: object) => {
          res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
          res.end(JSON.stringify(body));
        };
        if (req.url === '/healthz/live') return send(200, { status: 'ok' });
        if (req.url !== '/healthz/ready') return send(404, { status: 'not_found' });
        void (async () => {
          const checks: Record<string, boolean> = {};
          checks.redis = await redis
            .ping()
            .then((r) => r === 'PONG')
            .catch(() => false);
          checks.database = await db.$queryRaw`SELECT 1`.then(() => true).catch(() => false);
          checks.consumers = [simulation, ops, render].every((w) => w.isRunning());
          const ok = Object.values(checks).every(Boolean);
          send(ok ? 200 : 503, { status: ok ? 'ready' : 'degraded', checks });
        })();
      }).listen(HEALTH_PORT, '0.0.0.0')
    : null;
health?.on('error', (err) => log.warn({ err: err.message }, 'health server unavailable'));

async function shutdown(signal: string) {
  log.info({ signal }, 'worker shutting down');
  const force = setTimeout(() => process.exit(1), 20_000);
  force.unref();
  health?.close();
  await Promise.allSettled([simulation.close(), ops.close(), render.close(), opsQueue.close()]);
  await Promise.allSettled([redis.quit(), db.$disconnect()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
