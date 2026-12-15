import { resolve } from 'node:path';
import { config } from 'dotenv';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { FastifyInstance } from 'fastify';
import { createDb, type Db } from '@roamtwice/db';
import { createAuth } from '../../src/auth';
import { loadEnv } from '../../src/env';
import { makeCipher } from '../../src/lib/crypto';
import type { Mailer } from '../../src/lib/mail';
import { createStorage } from '../../src/lib/storage';
import { buildServer } from '../../src/server';
import { createDispatcher } from '../../src/services/outbox';
import { createHub } from '../../src/ws/hub';
import type { AiModel } from '../../src/services/ai';
import type { Optimizer } from '../../src/services/optimizer';

config({ path: resolve(import.meta.dirname, '../../../../.env'), quiet: true });

export interface Harness {
  app: FastifyInstance;
  db: Db;
  mails: { to: string; subject: string; text: string }[];
  close: () => Promise<void>;
  drain: () => Promise<void>;
  /** Swap the optional intake model (null = not configured). */
  setAi: (ai: AiModel | null) => void;
  /** Swap the optional repair solver (null = OPTIMIZER_URL unset). */
  setOptimizer: (o: Optimizer | null) => void;
  /** Run the periodic socket re-check now (sessions and memberships). */
  recheckSockets: () => Promise<void>;
}

const TABLES = [
  'outbox_event',
  'approval',
  'vote',
  'comment',
  'expense_entry',
  'actual_event',
  'location_grant',
  'checklist_item',
  'stress_run',
  'bookmark',
  'report',
  'publication',
  'recap',
  'upload',
  'revision',
  'branch',
  'invite',
  'private_input',
  'trip_member',
  'trip',
  'guest_draft',
  'idempotency_record',
  'audit_event',
  'job_record',
  'consent',
  'traveler_profile',
  'verification',
  'account',
  'session',
  '"user"',
];

export async function startHarness(): Promise<Harness> {
  const url = process.env.TEST_DATABASE_URL!;
  const env = loadEnv({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: url,
    REDIS_URL: `${process.env.REDIS_URL ?? 'redis://localhost:26379'}/2`,
    LOG_LEVEL: 'warn',
  });
  const db = createDb({ url, max: 5 });
  await db.$executeRawUnsafe(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  await redis.flushdb();
  const sub = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const pub = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const connection = { url: env.REDIS_URL };
  const queues = {
    simulation: new Queue('simulation-test', { connection }),
    ops: new Queue('ops-test', { connection }),
    render: new Queue('render-test', { connection }),
  };
  const mails: Harness['mails'] = [];
  const mailer: Mailer = {
    send: async (to, subject, text) => void mails.push({ to, subject, text }),
  };
  const dispatcher = createDispatcher(db, pub, console);
  let ai: AiModel | null = null;
  let optimizer: Optimizer | null = null;
  const { app, deps } = await buildServer(
    (log) => ({
      get ai() {
        return ai;
      },
      get optimizer() {
        return optimizer;
      },
      env,
      db,
      redis,
      auth: createAuth(env, db, mailer),
      cipher: makeCipher(env.APP_ENCRYPTION_KEY),
      mailer,
      queues,
      hub: createHub(db, sub, pub, log),
      storage: createStorage(env),
      log,
    }),
    { kick: () => dispatcher.kick(), logger: false },
  );
  await app.ready();
  return {
    app,
    db,
    mails,
    recheckSockets: () => deps.hub.recheckAll(),
    drain: () => dispatcher.drain(),
    setAi: (next) => {
      ai = next;
    },
    setOptimizer: (next) => {
      optimizer = next;
    },
    close: async () => {
      await app.close();
      await Promise.allSettled([
        ...Object.values(queues).map((q) => q.obliterate({ force: true }).then(() => q.close())),
        redis.quit(),
        sub.quit(),
        pub.quit(),
        db.$disconnect(),
      ]);
    },
  };
}

let nextIp = 0;

/**
 * A signed-in test user. Registers, follows the emailed verification link and signs in. Each user
 * gets its own client address, as real travelers would, so per-IP auth rate limits stay enforced.
 */
export async function user(
  h: Harness,
  name: string,
): Promise<{ cookie: string; email: string; id: string; ip: string }> {
  const n = ++nextIp;
  const ip = `10.77.${(n >> 8) & 255}.${n & 255}`;
  const email = `${name.toLowerCase().replace(/\W/g, '')}-${Date.now()}@example.test`;
  const password = 'correct-horse-battery-staple';
  const headers = { origin: 'http://localhost:3000', 'content-type': 'application/json' };
  const up = await h.app.inject({
    method: 'POST',
    url: '/api/auth/sign-up/email',
    headers,
    payload: { email, password, name },
    remoteAddress: ip,
  });
  if (up.statusCode !== 200) throw new Error(`sign-up failed ${up.statusCode} ${up.body}`);
  const mail = h.mails.filter((m) => m.to === email).at(-1);
  const link = mail?.text.match(/http:\/\/localhost:3000(\S+)/)?.[1];
  if (!link) throw new Error('verification mail missing');
  const v = await h.app.inject({ method: 'GET', url: link, remoteAddress: ip });
  if (v.statusCode >= 400) throw new Error(`verify failed ${v.statusCode}`);
  const inRes = await h.app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    headers,
    payload: { email, password },
    remoteAddress: ip,
  });
  if (inRes.statusCode !== 200) throw new Error(`sign-in failed ${inRes.statusCode} ${inRes.body}`);
  const cookies = ([] as string[]).concat(inRes.headers['set-cookie'] ?? []);
  const cookie = cookies.map((c) => c.split(';')[0]).join('; ');
  return { cookie, email, ip, id: JSON.parse(inRes.body).user.id };
}

export function as(h: Harness, u: { cookie: string; ip?: string } | null) {
  const call = async (
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: unknown,
    headers: Record<string, string> = {},
  ) => {
    const r = await h.app.inject({
      method,
      url,
      payload: payload as never,
      ...(u?.ip ? { remoteAddress: u.ip } : {}),
      headers: {
        ...(u ? { cookie: u.cookie } : {}),
        ...(payload !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
    });
    return {
      status: r.statusCode,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose JSON access in tests
      body: r.body ? (JSON.parse(r.body) as Record<string, any>) : {},
      raw: r.body,
    };
  };
  return {
    get: (url: string) => call('GET', url),
    post: (url: string, body?: unknown, headers?: Record<string, string>) =>
      call('POST', url, body ?? {}, headers),
    put: (url: string, body: unknown) => call('PUT', url, body),
    patch: (url: string, body: unknown) => call('PATCH', url, body),
    del: (url: string, body?: unknown) => call('DELETE', url, body),
  };
}

/* ---- Resilience helpers (appended; existing exports above are unchanged). ---- */

/** Queue names startHarness uses, so tests can attach their own BullMQ workers to them. */
export const TEST_QUEUE_NAMES = {
  simulation: 'simulation-test',
  ops: 'ops-test',
  render: 'render-test',
} as const;

/** The same validated environment startHarness builds (test database, Redis DB 2). */
export function testEnv() {
  return loadEnv({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: process.env.TEST_DATABASE_URL!,
    REDIS_URL: `${process.env.REDIS_URL ?? 'redis://localhost:26379'}/2`,
    LOG_LEVEL: 'warn',
  });
}

/** Sign an existing, verified test user in again, returning a second independent session cookie. */
export async function signIn(
  h: Harness,
  u: { email: string; ip: string },
  password = 'correct-horse-battery-staple',
): Promise<string> {
  const r = await h.app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
    payload: { email: u.email, password },
    remoteAddress: u.ip,
  });
  if (r.statusCode !== 200) throw new Error(`sign-in failed ${r.statusCode} ${r.body}`);
  return ([] as string[])
    .concat(r.headers['set-cookie'] ?? [])
    .map((c) => c.split(';')[0])
    .join('; ');
}

/** Poll until `check` returns a truthy value or the timeout passes. */
export async function until<T>(
  check: () => Promise<T | null | undefined | false>,
  { timeoutMs = 20_000, everyMs = 100, what = 'condition' } = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}
