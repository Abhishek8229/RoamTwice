import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import WebSocket from 'ws';
import { createStorage } from '../../src/lib/storage';
import { createDispatcher, emit } from '../../src/services/outbox';
import {
  createProcessors,
  STALE_RENDER_ERROR,
  STALE_RUN_ERROR,
  type Processors,
} from '../../../worker/src/jobs';
import {
  as,
  signIn,
  startHarness,
  TEST_QUEUE_NAMES,
  testEnv,
  until,
  user,
  type Harness,
} from './harness';

/**
 * Resilience evidence: worker crashes, interrupted renders, session expiry and revocation,
 * hostile uploads and outbox recovery. Everything runs against the real test Postgres, Redis and
 * S3 store; BullMQ workers are started in-process on the harness queues.
 */

let h: Harness;
let redis: Redis;
let queues: { simulation: Queue; render: Queue };
let processors: Processors;
const env = testEnv();
const connection = { url: env.REDIS_URL };
const storage = createStorage(env);
const quiet = { info: () => undefined, warn: () => undefined };

/** Test double for the ffmpeg pipeline: crash or succeed on demand, record stored objects. */
const renderer = {
  mode: 'ok' as 'ok' | 'crash',
  calls: 0,
  stored: [] as string[],
  async render() {
    renderer.calls++;
    if (renderer.mode === 'crash') throw new Error('ffmpeg exited 1: simulated encoder crash');
    return { bytes: Buffer.from('fake-mp4-bytes'), frames: 30, ms: 5 };
  },
  async store(key: string) {
    renderer.stored.push(key);
  },
};

beforeAll(async () => {
  h = await startHarness();
  redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  queues = {
    simulation: new Queue(TEST_QUEUE_NAMES.simulation, { connection }),
    render: new Queue(TEST_QUEUE_NAMES.render, { connection }),
  };
  processors = createProcessors({
    db: h.db,
    redis,
    key: Buffer.from(env.APP_ENCRYPTION_KEY, 'base64'),
    log: quiet,
    renderer,
    queues,
  });
});
afterAll(async () => {
  await Promise.allSettled([queues?.simulation.close(), queues?.render.close(), redis?.quit()]);
  await h?.close();
});

/**
 * Start a worker that takes one job, does `before` (like the real processor marking the row
 * running) and then dies: it is force-closed while the job is still active, so its lock is never
 * renewed or released by completion, exactly as when the worker process is killed.
 */
async function crashWorkerMidJob(queue: string, before: (job: Job) => Promise<void>) {
  let started!: () => void;
  const isStarted = new Promise<void>((r) => (started = r));
  const w = new Worker(
    queue,
    async (job) => {
      await before(job);
      started();
      await new Promise(() => undefined); // never finishes
    },
    // Same stall-check interval as the restarted worker: the check key it sets is shared.
    { connection, lockDuration: 1000, stalledInterval: 300 },
  );
  w.on('error', () => undefined);
  await isStarted;
  await w.close(true);
}

/** A healthy worker after the restart, wired exactly like apps/worker/src/index.ts. */
function restartedWorker(
  kind: 'simulation' | 'render',
  opts: { maxStalledCount: number },
): { worker: Worker; failed: string[]; stalled: string[] } {
  const failed: string[] = [];
  const stalled: string[] = [];
  const worker = new Worker(
    TEST_QUEUE_NAMES[kind],
    kind === 'simulation' ? processors.simulation : processors.render,
    { connection, lockDuration: 5000, stalledInterval: 300, ...opts },
  );
  worker.on('stalled', (id) => stalled.push(id));
  worker.on('failed', (job, err) => {
    failed.push(err.message);
    void processors.onFailed(kind, job, err);
  });
  worker.on('error', () => undefined);
  return { worker, failed, stalled };
}

async function sampleTrip(name: string) {
  const u = await user(h, name);
  const api = as(h, u);
  const t = (await api.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body as {
    tripId: string;
    branchId: string;
  };
  return { u, api, ...t };
}

async function startStress(
  api: ReturnType<typeof as>,
  t: { tripId: string; branchId: string },
  runs = 20,
) {
  const r = await api.post(`/api/v1/trips/${t.tripId}/branches/${t.branchId}/stress`, {
    baseRevision: 1,
    seed: 7,
    runs,
    repair: false,
    preset: 'default',
  });
  expect(r.status).toBe(202);
  return r.body.runId as string;
}

describe('worker restart and job retry (requirement 1)', () => {
  it('retries a stress run whose worker died mid-run and completes it', async () => {
    const { api, tripId, branchId } = await sampleTrip('CrashRetry');
    const runId = await startStress(api, { tripId, branchId });
    await crashWorkerMidJob(TEST_QUEUE_NAMES.simulation, async () => {
      await h.db.stressRun.update({
        where: { id: runId },
        data: { status: 'running', startedAt: new Date(), progress: 40 },
      });
    });
    // The row is now 'running' with nobody working on it.
    expect((await api.get(`/api/v1/trips/${tripId}/stress/${runId}`)).body.run.status).toBe(
      'running',
    );
    const { worker, stalled } = restartedWorker('simulation', { maxStalledCount: 1 });
    try {
      const run = await until(
        async () => {
          const r = (await api.get(`/api/v1/trips/${tripId}/stress/${runId}`)).body.run;
          return r.status === 'completed' ? r : null;
        },
        { what: 'stress run to complete after restart' },
      );
      expect(stalled).toContain(runId);
      expect(run.progress).toBe(100);
      expect(run.error).toBeNull();
      expect(run.summary.completed).toBe(20);
      await until(
        async () => (await (await queues.simulation.getJob(runId))!.getState()) === 'completed',
        { what: 'BullMQ job to complete' },
      );
    } finally {
      await worker.close();
    }
  });

  it('marks a run failed with a reason when it stalls beyond the retry limit', async () => {
    const { api, tripId, branchId } = await sampleTrip('CrashFail');
    const runId = await startStress(api, { tripId, branchId });
    await crashWorkerMidJob(TEST_QUEUE_NAMES.simulation, async () => {
      await h.db.stressRun.update({ where: { id: runId }, data: { status: 'running' } });
    });
    const { worker, failed } = restartedWorker('simulation', { maxStalledCount: 0 });
    try {
      const run = await until(
        async () => {
          const r = (await api.get(`/api/v1/trips/${tripId}/stress/${runId}`)).body.run;
          return r.status === 'failed' ? r : null;
        },
        { what: 'stalled run to be reported failed' },
      );
      expect(failed.some((m) => /stalled more than allowable limit/.test(m))).toBe(true);
      expect(run.error).toBe(STALE_RUN_ERROR);
      expect(run.finishedAt).not.toBeNull();
      expect(await (await queues.simulation.getJob(runId))!.getState()).toBe('failed');
      // The failed run no longer counts against the per-user limit; a new run is admitted and completes.
      const again = await startStress(api, { tripId, branchId }, 10);
      await until(
        async () =>
          (await api.get(`/api/v1/trips/${tripId}/stress/${again}`)).body.run.status ===
          'completed',
        { what: 'replacement run to complete' },
      );
    } finally {
      await worker.close();
    }
  });

  it('on worker start, fails rows left running or rendering whose queue job was lost', async () => {
    const { api, tripId, branchId } = await sampleTrip('Orphans');
    const orphan = await startStress(api, { tripId, branchId });
    const live = await startStress(api, { tripId, branchId });
    // Simulate lost Redis state: the orphan's job is gone but its row says 'running'.
    await (await queues.simulation.getJob(orphan))!.remove();
    await h.db.stressRun.update({ where: { id: orphan }, data: { status: 'running' } });
    const recap = (await api.post(`/api/v1/trips/${tripId}/recap`)).body.recap;
    await h.db.recap.update({ where: { id: recap.id }, data: { renderState: 'rendering' } });

    // Within the grace window nothing is touched (protects rows created just before enqueue).
    expect(await processors.recoverStale()).toEqual({ runs: 0, renders: 0 });
    const out = await processors.recoverStale(0);
    expect(out).toEqual({ runs: 1, renders: 1 });

    const o = (await api.get(`/api/v1/trips/${tripId}/stress/${orphan}`)).body.run;
    expect(o).toMatchObject({ status: 'failed', error: STALE_RUN_ERROR });
    // A run whose job is still queued is left for BullMQ.
    expect((await api.get(`/api/v1/trips/${tripId}/stress/${live}`)).body.run.status).toBe(
      'queued',
    );
    const r = await recapOf(api, tripId);
    expect(r).toMatchObject({ renderState: 'failed', renderError: STALE_RENDER_ERROR });
    await (await queues.simulation.getJob(live))!.remove();
  });
});

/** The owner's recap as the API reports it; fails loudly on a non-200 answer. */
async function recapOf(api: ReturnType<typeof as>, tripId: string) {
  const r = await api.get(`/api/v1/trips/${tripId}/recap`);
  if (r.status !== 200 || !r.body.recap) throw new Error(`GET recap ${r.status} ${r.raw}`);
  return r.body.recap;
}

describe('interrupted recap render (requirement 2)', () => {
  it('reports a crashing render as failed with its error, and a retry succeeds', async () => {
    const { api, tripId } = await sampleTrip('RenderCrash');
    const recap = (await api.post(`/api/v1/trips/${tripId}/recap`)).body.recap;
    expect(recap.renderState).toBe('none');
    renderer.mode = 'crash';
    renderer.calls = 0;
    const start = await api.post(`/api/v1/trips/${tripId}/recap/render`);
    expect(start.status).toBe(202);
    expect(start.body.recap.renderState).toBe('queued');
    const { worker, failed } = restartedWorker('render', { maxStalledCount: 1 });
    try {
      const failedRecap = await until(
        async () => {
          const r = await recapOf(api, tripId);
          return r.renderState === 'failed' ? r : null;
        },
        { what: 'render to fail after its retries' },
      );
      // Both attempts (attempts: 2) ran and failed; the row carries the encoder error.
      expect(renderer.calls).toBe(2);
      // BullMQ emits 'failed' just after the processor has written the row.
      await until(async () => failed.length === 2, { what: 'second failed event' });
      expect(failedRecap.renderError).toMatch(/ffmpeg exited 1/);
      expect((await api.get(`/api/v1/trips/${tripId}/recap/video`)).status).toBe(404);

      renderer.mode = 'ok';
      const retry = await api.post(`/api/v1/trips/${tripId}/recap/render`);
      expect(retry.status).toBe(202);
      expect(retry.body.recap).toMatchObject({ renderState: 'queued', renderError: null });
      await until(async () => (await recapOf(api, tripId)).renderState === 'ready', {
        what: 'retried render to finish',
      });
      expect(renderer.stored).toContain(`renders/${recap.id}.mp4`);
      const video = await api.get(`/api/v1/trips/${tripId}/recap/video`);
      expect(video.status).toBe(200);
      expect(video.body.url).toContain(`renders/${recap.id}.mp4`);
    } finally {
      await worker.close();
    }
  });

  it('recovers a render whose worker died mid-render instead of leaving it rendering', async () => {
    const { api, tripId } = await sampleTrip('RenderDied');
    const recap = (await api.post(`/api/v1/trips/${tripId}/recap`)).body.recap;
    renderer.mode = 'ok';
    expect((await api.post(`/api/v1/trips/${tripId}/recap/render`)).status).toBe(202);
    await crashWorkerMidJob(TEST_QUEUE_NAMES.render, async () => {
      await h.db.recap.update({
        where: { id: recap.id },
        data: { renderState: 'rendering', progress: 40 },
      });
    });
    // While a render is in flight the API refuses to enqueue another one.
    const waiting = await queues.render.getJobCountByTypes('waiting', 'active', 'delayed');
    const dup = await api.post(`/api/v1/trips/${tripId}/recap/render`);
    expect(dup.body.recap.renderState).toBe('rendering');
    expect(await queues.render.getJobCountByTypes('waiting', 'active', 'delayed')).toBe(waiting);

    const { worker } = restartedWorker('render', { maxStalledCount: 0 });
    try {
      const r = await until(
        async () => {
          const x = await recapOf(api, tripId);
          return x.renderState === 'failed' ? x : null;
        },
        { what: 'interrupted render to be reported failed' },
      );
      expect(r.renderError).toBe(STALE_RENDER_ERROR);
      const retry = await api.post(`/api/v1/trips/${tripId}/recap/render`);
      expect(retry.body.recap.renderState).toBe('queued');
      await until(async () => (await recapOf(api, tripId)).renderState === 'ready', {
        what: 'retried render to finish',
      });
    } finally {
      await worker.close();
    }
  });
});

/**
 * Open the API WebSocket against the in-process server and record its frames and close code.
 * The server listens on an ephemeral loopback port (never 3000/4000/4100); fastify's injectWS
 * answers the upgrade with 500 under this plugin stack, so a real socket is used instead.
 */
let wsBase = '';
async function openSocket(cookie: string) {
  if (!wsBase) wsBase = (await h.app.listen({ port: 0, host: '127.0.0.1' })).replace(/^http/, 'ws');
  const frames: { name: string; payload: unknown }[] = [];
  const ws = new WebSocket(`${wsBase}/ws`, { headers: { cookie } });
  ws.on('message', (d) => frames.push(JSON.parse(String(d))));
  const closed = new Promise<{ code: number; reason: string }>((r) =>
    ws.on('close', (code, reason) => r({ code, reason: String(reason) })),
  );
  ws.on('error', () => undefined);
  return { ws, frames, closed };
}
const withTimeout = <T>(p: Promise<T>, ms = 5000) =>
  Promise.race([
    p,
    new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timed out')), ms)),
  ]);

describe('session expiry and revocation (requirement 3)', () => {
  it('rejects an expired session on HTTP routes and the WebSocket', async () => {
    const u = await user(h, 'Expiring');
    expect((await as(h, u).get('/api/v1/trips')).status).toBe(200);
    await h.db.session.updateMany({
      where: { userId: u.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const r = await as(h, u).get('/api/v1/trips');
    expect(r.status).toBe(401);
    expect(r.body.error.code).toBe('unauthenticated');
    expect(
      (await as(h, u).post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).status,
    ).toBe(401);
    const s = await openSocket(u.cookie);
    expect(await withTimeout(s.closed)).toEqual({ code: 4001, reason: 'sign in required' });
    expect(s.frames.some((f) => f.name === 'hello')).toBe(false);
  });

  it('rejects revoked sessions and keeps the other session working', async () => {
    const u = await user(h, 'Revoked');
    const second = await signIn(h, u);
    const other = { cookie: second, ip: u.ip };
    // Session 2 signs every other device out.
    const rv = await h.app.inject({
      method: 'POST',
      url: '/api/auth/revoke-other-sessions',
      headers: {
        cookie: second,
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
      },
      payload: {},
      remoteAddress: u.ip,
    });
    expect(rv.statusCode).toBe(200);
    expect((await as(h, u).get('/api/v1/trips')).status).toBe(401);
    expect(await withTimeout((await openSocket(u.cookie)).closed)).toMatchObject({ code: 4001 });
    expect((await as(h, other).get('/api/v1/trips')).status).toBe(200);
    const live = await openSocket(second);
    await until(async () => live.frames.some((f) => f.name === 'hello'), { what: 'hello frame' });
    // Server-side revocation (row deleted, e.g. by an operator or account deletion).
    await h.db.session.deleteMany({ where: { userId: u.id } });
    expect((await as(h, other).get('/api/v1/trips')).status).toBe(401);
    // A socket that was already open closes at the next periodic re-check.
    await h.recheckSockets();
    expect(await withTimeout(live.closed)).toMatchObject({ code: 4001 });
  });

  it('sign-out clears the cookie, invalidates it and closes the open socket', async () => {
    const u = await user(h, 'SignOut');
    const sessionsBefore = await h.db.session.count({ where: { userId: u.id } });
    const live = await openSocket(u.cookie);
    await until(async () => live.frames.some((f) => f.name === 'hello'), { what: 'hello frame' });
    const out = await h.app.inject({
      method: 'POST',
      url: '/api/auth/sign-out',
      headers: {
        cookie: u.cookie,
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
      },
      payload: {},
      remoteAddress: u.ip,
    });
    expect(out.statusCode).toBe(200);
    const cleared = ([] as string[])
      .concat(out.headers['set-cookie'] ?? [])
      .find((c) => c.startsWith('roamtwice.session_token='));
    expect(cleared).toBeDefined();
    expect(cleared).toMatch(/^roamtwice\.session_token=;|Max-Age=0/i);
    expect(await withTimeout(live.closed)).toEqual({ code: 4001, reason: 'session ended' });
    expect((await as(h, u).get('/api/v1/trips')).status).toBe(401);
    expect(await withTimeout((await openSocket(u.cookie)).closed)).toMatchObject({ code: 4001 });
    // Exactly the signed-out session row is gone (verification's auto sign-in made another).
    expect(await h.db.session.count({ where: { userId: u.id } })).toBe(sessionsBefore - 1);
  });
});

describe('corrupt, disguised, oversized and empty uploads (requirement 4)', () => {
  const MB = 1024 * 1024;

  async function intent(api: ReturnType<typeof as>, tripId: string, mime: string, bytes: number) {
    return api.post(`/api/v1/trips/${tripId}/uploads/intent`, {
      mime,
      bytes,
      purpose: 'booking',
    });
  }
  async function putContent(
    u: { cookie: string; ip: string },
    id: string,
    mime: string,
    body: Buffer,
  ) {
    const r = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/uploads/${id}/content`,
      headers: { cookie: u.cookie, 'content-type': mime },
      remoteAddress: u.ip,
      payload: body,
    });
    return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : {} };
  }
  async function objectExists(key: string) {
    return storage.get(key).then(
      () => true,
      () => false,
    );
  }
  /** The upload is unusable: hidden from lists, not downloadable, not confirmable again. */
  async function expectUnusable(
    api: ReturnType<typeof as>,
    u: { cookie: string; ip: string },
    tripId: string,
    id: string,
    mime: string,
  ) {
    const row = await h.db.upload.findUniqueOrThrow({ where: { id } });
    expect(row.status).not.toBe('ready');
    expect(await objectExists(row.objectKey)).toBe(false);
    const list = (await api.get(`/api/v1/trips/${tripId}/uploads`)).body.items as { id: string }[];
    expect(list.map((i) => i.id)).not.toContain(id);
    if (row.status === 'rejected') {
      expect(row.deletedAt).not.toBeNull();
      expect((await api.get(`/api/v1/uploads/${id}`)).status).toBe(404);
      expect((await api.post(`/api/v1/uploads/${id}/confirm`, {})).status).toBe(404);
      expect((await putContent(u, id, mime, Buffer.from('%PDF-1.4'))).status).toBe(404);
    }
  }

  it('rejects files whose bytes do not match the declared type and discards them', async () => {
    const { u, api, tripId } = await sampleTrip('Disguise');
    const pe = Buffer.concat([
      Buffer.from('MZ'),
      Buffer.from([0x90, 0, 3, 0, 0, 0, 4, 0]),
      Buffer.alloc(64),
    ]);
    const elf = Buffer.concat([
      Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0]),
      Buffer.alloc(64),
    ]);
    const cases: [string, Buffer][] = [
      ['application/pdf', Buffer.from('Booking ref ABC123 - this is plain text, not a PDF')],
      ['application/pdf', pe],
      ['image/png', elf],
      ['image/jpeg', Buffer.from('<html><script>alert(1)</script></html>')],
      ['text/plain', pe],
    ];
    for (const [mime, bytes] of cases) {
      const i = await intent(api, tripId, mime, bytes.length);
      expect(i.status).toBe(201);
      expect((await putContent(u, i.body.uploadId, mime, bytes)).status).toBe(200);
      const c = await api.post(`/api/v1/uploads/${i.body.uploadId}/confirm`, {});
      expect(c.status, `${mime} disguised upload`).toBe(400);
      expect(c.body.error.message).toMatch(/does not match its type/);
      await expectUnusable(api, u, tripId, i.body.uploadId, mime);
      expect((await h.db.upload.findUniqueOrThrow({ where: { id: i.body.uploadId } })).status).toBe(
        'rejected',
      );
    }
  });

  it('rejects oversized uploads at intent, on the same-origin path and after a direct store upload', async () => {
    const { u, api, tripId } = await sampleTrip('Oversize');
    const before = await h.db.upload.count();
    const big = await intent(api, tripId, 'image/png', 8 * MB + 1);
    expect(big.status).toBe(400);
    expect(big.body.error.message).toMatch(/too large.*8 MB/);
    expect(await h.db.upload.count()).toBe(before);

    const png = (n: number) =>
      Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(n - 8, 1),
      ]);
    // Declared small, sent large through the API: refused before anything is stored.
    const i1 = await intent(api, tripId, 'image/png', 1000);
    const p1 = await putContent(u, i1.body.uploadId, 'image/png', png(8 * MB + 1));
    expect(p1.status).toBe(400);
    expect(p1.body.error.message).toMatch(/too large.*8 MB/);
    await expectUnusable(api, u, tripId, i1.body.uploadId, 'image/png');
    expect((await api.post(`/api/v1/uploads/${i1.body.uploadId}/confirm`, {})).status).toBe(400);
    // Above the transport limit the body is not even read.
    const p2 = await putContent(u, i1.body.uploadId, 'image/png', png(10 * MB + 10));
    expect(p2.status).toBe(413);
    expect(p2.body.error.code).toBe('payload_too_large');

    // Declared small, sent large straight to the object store (signed PUT): rejected on confirm.
    const i2 = await intent(api, tripId, 'image/png', 1000);
    const row = await h.db.upload.findUniqueOrThrow({ where: { id: i2.body.uploadId } });
    await storage.put(row.objectKey, png(8 * MB + 1), 'image/png');
    const c2 = await api.post(`/api/v1/uploads/${i2.body.uploadId}/confirm`, {});
    expect(c2.status).toBe(400);
    expect(c2.body.error.message).toMatch(/larger than the 8 MB limit/);
    await expectUnusable(api, u, tripId, i2.body.uploadId, 'image/png');

    // The signed URL itself covers the declared length: a larger body is refused by the store.
    const i3 = await intent(api, tripId, 'image/png', 1000);
    const signed = await fetch(i3.body.url as string, {
      method: 'PUT',
      headers: { 'content-type': 'image/png' },
      body: png(4000),
    }).catch(() => null);
    expect(signed?.ok ?? false).toBe(false);
    // ...while the declared size goes through.
    const exact = await fetch(i3.body.url as string, {
      method: 'PUT',
      headers: { 'content-type': 'image/png' },
      body: png(1000),
    });
    expect(exact.ok).toBe(true);
  });

  it('rejects zero-byte uploads with a clear message on every path', async () => {
    const { u, api, tripId } = await sampleTrip('Empty');
    const before = await h.db.upload.count();
    const z = await intent(api, tripId, 'text/plain', 0);
    expect(z.status).toBe(400);
    expect(z.body.error.message).toMatch(/empty/i);
    expect(await h.db.upload.count()).toBe(before);

    const i1 = await intent(api, tripId, 'text/plain', 10);
    const p1 = await putContent(u, i1.body.uploadId, 'text/plain', Buffer.alloc(0));
    expect(p1.status).toBe(400);
    expect(p1.body.error.message).toMatch(/empty/i);
    await expectUnusable(api, u, tripId, i1.body.uploadId, 'text/plain');

    // A zero-byte object written straight to the store must not become a 'ready' upload.
    const i2 = await intent(api, tripId, 'text/plain', 10);
    const row = await h.db.upload.findUniqueOrThrow({ where: { id: i2.body.uploadId } });
    await storage.put(row.objectKey, Buffer.alloc(0), 'text/plain');
    const c2 = await api.post(`/api/v1/uploads/${i2.body.uploadId}/confirm`, {});
    expect(c2.status).toBe(400);
    expect(c2.body.error.message).toMatch(/empty/i);
    await expectUnusable(api, u, tripId, i2.body.uploadId, 'text/plain');
  });
});

describe('outbox recovery (requirement 5)', () => {
  async function outboxFixture(name: string) {
    const { tripId } = await sampleTrip(name);
    // Trip creation events go out through the healthy harness dispatcher first.
    await until(
      async () => {
        await h.drain();
        return (await h.db.outboxEvent.count({ where: { tripId, publishedAt: null } })) === 0;
      },
      { what: 'trip creation events to publish' },
    );
    // Let a drain loop that was still finishing go idle, so it cannot pick up the rows below.
    await new Promise((r) => setTimeout(r, 500));
    await h.drain();
    const base = (await h.db.trip.findUniqueOrThrow({ where: { id: tripId } })).seq;
    const sub = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
    const seen: number[] = [];
    sub.on('message', (_ch, msg) => {
      const seq = (JSON.parse(msg) as { seq: number }).seq;
      if (seq > base) seen.push(seq); // ignore a late copy of the creation events
    });
    await sub.subscribe(`trip:${tripId}`);
    const pub = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
    const bus = {
      mode: 'up' as 'up' | 'down',
      /** When set, this many publishes succeed and then the connection fails. */
      allow: Infinity,
      publish(channel: string, message: string) {
        if (this.mode === 'down' || this.allow-- <= 0)
          return Promise.reject(new Error('Connection is closed. (simulated Redis outage)'));
        return pub.publish(channel, message);
      },
    };
    const errorsLogged: string[] = [];
    const log = { error: (o: object) => errorsLogged.push(JSON.stringify(o)) };
    const write = (n: number) =>
      h.db.$transaction(async (tx) => {
        for (let i = 0; i < n; i++)
          await emit(tx, tripId, 'comment.created', { commentId: `c-${i}` });
      });
    const unpublished = () => h.db.outboxEvent.count({ where: { tripId, publishedAt: null } });
    const settle = async (expected: number) => {
      await until(async () => seen.length >= expected, { timeoutMs: 5000, what: 'bus messages' });
      await new Promise((r) => setTimeout(r, 300)); // let any duplicates arrive
    };
    const close = () => Promise.allSettled([sub.quit(), pub.quit()]);
    return { tripId, base, seen, bus, errorsLogged, log, write, unpublished, settle, close };
  }

  it('delivers events written during a publish outage once, in order, after recovery', async () => {
    const f = await outboxFixture('OutboxDown');
    try {
      const d = createDispatcher(h.db, f.bus as unknown as Redis, f.log);
      f.bus.mode = 'down';
      await f.write(3);
      await d.drain();
      expect(f.errorsLogged.length).toBeGreaterThan(0);
      expect(await f.unpublished()).toBe(3);
      expect(f.seen).toEqual([]);

      // Redis comes back for two publishes and drops again mid-batch.
      f.bus.mode = 'up';
      f.bus.allow = 2;
      await f.write(2);
      await d.drain();
      await f.settle(2);
      expect(await f.unpublished()).toBe(3);

      // Full recovery.
      f.bus.allow = Infinity;
      await d.drain();
      await f.settle(5);
      const expected = Array.from({ length: 5 }, (_, i) => f.base + 1 + i);
      expect(f.seen).toEqual(expected); // all five, each exactly once, in sequence order
      expect(await f.unpublished()).toBe(0);
    } finally {
      await f.close();
    }
  });

  it('two dispatchers recovering at once do not publish any sequence number twice', async () => {
    const f = await outboxFixture('OutboxRace');
    try {
      const d1 = createDispatcher(h.db, f.bus as unknown as Redis, f.log);
      const d2 = createDispatcher(h.db, f.bus as unknown as Redis, f.log);
      f.bus.mode = 'down';
      await f.write(250); // more than one 200-row batch
      await Promise.all([d1.drain(), d2.drain()]);
      expect(await f.unpublished()).toBe(250);
      f.bus.mode = 'up';
      await Promise.all([d1.drain(), d2.drain(), d1.drain()]);
      await f.settle(250);
      expect(new Set(f.seen).size).toBe(250);
      expect(f.seen).toHaveLength(250);
      expect([...f.seen].sort((a, b) => a - b)).toEqual(
        Array.from({ length: 250 }, (_, i) => f.base + 1 + i),
      );
      expect(await f.unpublished()).toBe(0);
    } finally {
      await f.close();
    }
  });
});
