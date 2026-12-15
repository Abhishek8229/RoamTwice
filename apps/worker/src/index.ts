import { config } from 'dotenv';
import { resolve } from 'node:path';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import pino from 'pino';
import { createDb } from '@roamtwice/db';
import { createServer } from 'node:http';
import { createProcessors } from './jobs';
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

/** Heavy recap renders run in their own queue; encoding lives in render.ts. */
const s3 = s3FromEnv();
const BUCKET = process.env.S3_BUCKET ?? 'roamtwice-private';
const simulationQueue = new Queue('simulation', { connection });
const renderQueue = new Queue('render', { connection });
const processors = createProcessors({
  db,
  redis,
  key: KEY,
  log,
  renderer: {
    render: (job, opts) => renderVideo(job, { s3, bucket: BUCKET, ...opts }),
    store: (key, bytes) => upload(s3, BUCKET, key, bytes),
  },
  queues: { simulation: simulationQueue, render: renderQueue },
});

const simulation = new Worker('simulation', processors.simulation, {
  connection,
  concurrency: 2,
  lockDuration: 60_000,
});
const ops = new Worker('ops', processors.ops, { connection, concurrency: 4 });
const render = new Worker('render', processors.render, {
  connection,
  concurrency: Number(process.env.RENDER_MAX_CONCURRENCY ?? 1),
  lockDuration: 120_000,
});
const opsQueue = new Queue('ops', { connection });
await opsQueue.upsertJobScheduler('purge-hourly', { every: 3600_000 }, { name: 'purge', data: {} });

for (const w of [simulation, ops, render]) {
  w.on('failed', (job, err) => {
    log.warn(
      { queue: w.name, jobId: job?.id, attempts: job?.attemptsMade, err: err.message },
      'job failed',
    );
    if (w === simulation || w === render)
      void processors
        .onFailed(w === simulation ? 'simulation' : 'render', job, err)
        .catch((e) => log.warn({ err: (e as Error).message }, 'failed-job reconcile failed'));
  });
  w.on('error', (err) => log.error({ queue: w.name, err: err.message }, 'worker error'));
}
// A previous worker may have died with rows still 'running'/'rendering' whose jobs are gone.
await processors
  .recoverStale()
  .catch((err) => log.warn({ err: (err as Error).message }, 'stale job recovery failed'));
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
  await Promise.allSettled([
    simulation.close(),
    ops.close(),
    render.close(),
    opsQueue.close(),
    simulationQueue.close(),
    renderQueue.close(),
  ]);
  await Promise.allSettled([redis.quit(), db.$disconnect()]);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
