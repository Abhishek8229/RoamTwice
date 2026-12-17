import type { FastifyBaseLogger, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import type { Queue } from 'bullmq';
import { fromNodeHeaders } from 'better-auth/node';
import { errors } from '@roamtwice/contracts';
import type { Db } from '@roamtwice/db';
import type { Auth } from './auth';
import type { Env } from './env';
import type { Cipher } from './lib/crypto';
import type { Hub } from './ws/hub';
import type { Storage } from './lib/storage';
import type { AiModel } from './services/ai';
import type { Optimizer } from './services/optimizer';

export interface Queues {
  readonly simulation: Queue;
  readonly ops: Queue;
  readonly render: Queue;
}

export interface AppDeps {
  readonly env: Env;
  readonly db: Db;
  readonly redis: Redis;
  readonly auth: Auth;
  readonly cipher: Cipher;
  readonly queues: Queues;
  readonly hub: Hub;
  readonly storage: Storage;
  readonly log: FastifyBaseLogger;
  /** Optional intake model (F01); null when no provider is configured. */
  readonly ai?: AiModel | null;
  /** Optional OR-Tools service (F03); null when OPTIMIZER_URL is unset. */
  readonly optimizer?: Optimizer | null;
}

export interface SessionUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly emailVerified: boolean;
  readonly isAnonymous: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    sessionUser?: SessionUser | null;
  }
}

/** Resolve the acting user from the session cookie. The client never chooses who it is. */
export async function currentUser(deps: AppDeps, req: FastifyRequest): Promise<SessionUser | null> {
  if (req.sessionUser !== undefined) return req.sessionUser;
  const session = await deps.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  const u = session?.user;
  req.sessionUser = u
    ? {
        id: u.id,
        email: u.email,
        name: u.name,
        emailVerified: u.emailVerified,
        isAnonymous: u.isAnonymous ?? false,
      }
    : null;
  if (u) {
    const row = await deps.db.user.findUnique({ where: { id: u.id }, select: { deletedAt: true } });
    if (row?.deletedAt) req.sessionUser = null;
  }
  return req.sessionUser;
}

export async function requireUser(deps: AppDeps, req: FastifyRequest): Promise<SessionUser> {
  const u = await currentUser(deps, req);
  if (!u) throw errors.unauthenticated();
  return u;
}

/** Only a signed-in Google account may own a trip or issue invites. */
export async function requireOwnerAccount(
  deps: AppDeps,
  req: FastifyRequest,
): Promise<SessionUser> {
  const user = await requireUser(deps, req);
  if (user.isAnonymous)
    throw errors.forbidden('Continue with Google to own a trip or send invites');
  return user;
}

export function idempotencyKey(req: FastifyRequest): string | undefined {
  const k = req.headers['idempotency-key'];
  return typeof k === 'string' && k.length > 0 && k.length <= 128 ? k : undefined;
}

export type Reply = FastifyReply;

/**
 * Route rate limit keyed on the signed-in account, falling back to the client address. Proxy
 * headers or rotating addresses cannot multiply an account's allowance, and a forged cookie
 * resolves to no user, so it falls back to the (proxy-verified) address.
 */
export function accountLimit(deps: AppDeps, max: number, timeWindow: string) {
  return {
    max,
    timeWindow,
    keyGenerator: async (req: FastifyRequest) => {
      const u = await currentUser(deps, req).catch(() => null);
      return u ? `u:${u.id}` : `ip:${req.ip}`;
    },
  };
}
