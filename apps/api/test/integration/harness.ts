import { resolve } from 'node:path';
import { config } from 'dotenv';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import type { FastifyInstance } from 'fastify';
import { createDb, type Db } from '@roamtwice/db';
import { createAuth } from '../../src/auth';
import { loadEnv } from '../../src/env';
import { makeCipher } from '../../src/lib/crypto';
import {
  FIXTURE_CLIENT_ID,
  FIXTURE_CLIENT_SECRET,
  googleCallback,
  installGoogleFixture,
} from '../google-oauth-fixture.mjs';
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
  const stopGoogleFixture = installGoogleFixture();
  const url = process.env.TEST_DATABASE_URL!;
  const env = loadEnv({
    ...process.env,
    NODE_ENV: 'test',
    DATABASE_URL: url,
    GOOGLE_CLIENT_ID: FIXTURE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: FIXTURE_CLIENT_SECRET,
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
      auth: createAuth(env, db),
      cipher: makeCipher(env.APP_ENCRYPTION_KEY),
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
    recheckSockets: () => deps.hub.recheckAll(),
    drain: () => dispatcher.drain(),
    setAi: (next) => {
      ai = next;
    },
    setOptimizer: (next) => {
      optimizer = next;
    },
    close: async () => {
      stopGoogleFixture();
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

/** Real OAuth state/callback/session flow against a test-only Google token endpoint. */
export async function fixtureSignIn(
  h: Harness,
  details: { name: string; email: string; ip: string },
) {
  const origin = 'http://localhost:3000';
  const start = await h.app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/social',
    headers: { origin, 'content-type': 'application/json' },
    payload: { provider: 'google', callbackURL: '/dashboard', disableRedirect: true },
    remoteAddress: details.ip,
  });
  if (start.statusCode !== 200)
    throw new Error('Google initiation failed: ' + start.statusCode + ' ' + start.body);
  const callback = googleCallback(start.json().url, details);
  const result = await h.app.inject({
    method: 'GET',
    url: callback.pathname + callback.search,
    headers: { cookie: cookiesOf(start.headers['set-cookie']) },
    remoteAddress: details.ip,
  });
  if (
    result.statusCode !== 302 ||
    new URL(result.headers.location ?? '/', origin).href !== origin + '/dashboard'
  )
    throw new Error(
      'OAuth callback did not reach dashboard: ' +
        result.statusCode +
        ' ' +
        result.headers.location,
    );
  const cookie = cookiesOf(result.headers['set-cookie']);
  const check = await h.app.inject({
    method: 'GET',
    url: '/api/auth/get-session',
    headers: { cookie },
    remoteAddress: details.ip,
  });
  const id = (check.json() as { user?: { id: string } } | null)?.user?.id;
  if (!id) throw new Error('No Google session cookie was issued: ' + check.statusCode);
  return { cookie, id, email: details.email, ip: details.ip };
}

function cookiesOf(input: string | string[] | undefined) {
  return ([] as string[])
    .concat(input ?? [])
    .map((c) => c.split(';')[0])
    .join('; ');
}

export function user(h: Harness, name: string) {
  const n = ++nextIp;
  const ip = '10.77.' + ((n >> 8) & 255) + '.' + (n & 255);
  const email =
    name.toLowerCase().replace(/\W/g, '') + '-' + Date.now() + '-' + n + '@example.test';
  return fixtureSignIn(h, { email, ip, name });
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

/** Sign the same Google identity in again and return another independent session. */
export async function signIn(h: Harness, u: { email: string; ip: string }): Promise<string> {
  return (await fixtureSignIn(h, { ...u, name: 'Returning traveler' })).cookie;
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
