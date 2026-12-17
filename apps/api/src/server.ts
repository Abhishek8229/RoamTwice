import Fastify, { type FastifyInstance } from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import { fromNodeHeaders } from 'better-auth/node';
import { HttpError } from '@roamtwice/contracts';
import { randomUUID } from 'node:crypto';
import { currentUser, type AppDeps } from './context';
import { httpDuration } from './lib/metrics';
import { healthRoutes } from './routes/health';
import { intakeRoutes } from './routes/intake';
import { itineraryRoutes } from './routes/itineraries';
import { editRoutes } from './routes/edits';
import { meRoutes } from './routes/me';
import { tripRoutes } from './routes/trips';
import { planRoutes } from './routes/plans';
import { collabRoutes } from './routes/collab';
import { moneyRoutes } from './routes/money';
import { travelRoutes } from './routes/travel';
import { jobRoutes } from './routes/jobs';
import { discoverRoutes } from './routes/discover';
import { communityRoutes } from './routes/community';
import { mediaRoutes } from './routes/media';
import { recapRoutes } from './routes/recap';

/**
 * Trust exactly N proxy hops of X-Forwarded-For (as proxy-addr does for a number), so req.ip is
 * the address the nearest trusted proxy saw, never the client-written left end of the header.
 */
export const trustProxyHops = (hops: number) => (_address: string, hop: number) => hop < hops;

export interface BuildOptions {
  readonly kick: () => void;
  readonly logger?: boolean | object;
  /** Trusted proxy hops for X-Forwarded-For (env TRUST_PROXY_HOPS); defaults to 1. */
  readonly trustProxyHops?: number;
}

export async function buildServer(
  make: (log: FastifyInstance['log']) => AppDeps,
  opts: BuildOptions,
): Promise<{ app: FastifyInstance; deps: AppDeps }> {
  const app = Fastify({
    logger: opts.logger ?? {
      level: process.env.LOG_LEVEL ?? 'info',
      // OAuth callbacks and invite routes carry one-time credentials in their URLs.
      serializers: {
        req: (req: { method: string; url: string }) => ({
          method: req.method,
          url: req.url
            ?.replace(/^(\/api\/auth\/[^?]+)\?.*$/, '$1?[redacted]')
            .replace(/^(\/api\/v1\/invites\/)(?!accept(?:[/?]|$))[^/?]+(?:\?.*)?$/, '$1[redacted]'),
        }),
      },
      redact: {
        paths: [
          'req.headers.cookie',
          'req.headers.authorization',
          'res.headers["set-cookie"]',
          '*.password',
          '*.token',
          '*.claimToken',
        ],
        censor: '[redacted]',
      },
    },
    genReqId: (req) => {
      const h = req.headers['x-correlation-id'];
      return typeof h === 'string' && /^[\w-]{8,64}$/.test(h) ? h : randomUUID();
    },
    trustProxy: trustProxyHops(opts.trustProxyHops ?? 1),
    bodyLimit: 2 * 1024 * 1024,
  });
  const deps = make(app.log);

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-site' },
  });
  await app.register(rateLimit, {
    global: true,
    max: 600,
    timeWindow: '1 minute',
    redis: deps.redis,
    nameSpace: 'rl:',
    keyGenerator: (req) => req.ip,
    skipOnError: true,
    errorResponseBuilder: (req, ctx) =>
      new HttpError(429, 'rate_limited', 'Too many requests. Please wait and retry.', {
        retryAfterSec: Math.ceil(ctx.ttl / 1000),
      }),
  });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-correlation-id', req.id);
  });
  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions?.url ?? 'unmatched';
    httpDuration.observe(
      { method: req.method, route, status: `${Math.floor(reply.statusCode / 100)}xx` },
      reply.elapsedTime / 1000,
    );
  });

  app.setErrorHandler((err, req, reply) => {
    const correlationId = String(req.id);
    if (err instanceof HttpError) {
      if (err.extra.retryAfterSec) reply.header('retry-after', String(err.extra.retryAfterSec));
      return reply
        .status(err.status)
        .send({ error: { code: err.code, message: err.message, correlationId, ...err.extra } });
    }
    const e = err as { statusCode?: number; code?: string; message?: string; validation?: unknown };
    if (e.statusCode === 413 || e.code === 'FST_ERR_CTP_BODY_TOO_LARGE')
      return reply.status(413).send({
        error: { code: 'payload_too_large', message: 'Request body is too large', correlationId },
      });
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500)
      return reply.status(e.statusCode).send({
        error: { code: 'bad_request', message: e.message ?? 'Bad request', correlationId },
      });
    req.log.error({ err }, 'unhandled error');
    return reply.status(500).send({
      error: {
        code: 'internal',
        message: 'Something went wrong on our side. Please retry.',
        correlationId,
      },
    });
  });
  app.setNotFoundHandler((req, reply) =>
    reply
      .status(404)
      .send({ error: { code: 'not_found', message: 'Not found', correlationId: String(req.id) } }),
  );

  // Public auth surface: Google OAuth and ordinary session lifecycle only.
  // Anonymous session creation is a server-side step in valid invite acceptance.
  const publicAuth = new Set([
    'POST /api/auth/sign-in/social',
    'GET /api/auth/callback/google',
    'POST /api/auth/callback/google',
    'GET /api/auth/get-session',
    'POST /api/auth/get-session',
    'POST /api/auth/sign-out',
    'POST /api/auth/revoke-other-sessions',
    'GET /api/auth/error',
  ]);
  // Better Auth catch-all (same-origin via the web proxy).
  app.route({
    method: ['GET', 'POST'],
    url: '/api/auth/*',
    // Credential endpoints are strict per IP. Session reads happen on every page load and many
    // travelers can share one address (campus, office, mobile carrier NAT), so they get more room.
    config: {
      rateLimit: {
        max: (req: { url: string }) => (req.url.startsWith('/api/auth/get-session') ? 600 : 60),
        timeWindow: '1 minute',
      },
    },
    async handler(req, reply) {
      const url = new URL(req.url, deps.env.NEXT_PUBLIC_APP_URL);
      if (!publicAuth.has(req.method + ' ' + url.pathname))
        throw new HttpError(404, 'not_found', 'This sign-in method is not available');
      if (url.pathname === '/api/auth/sign-in/social') {
        if ((req.body as { provider?: unknown } | null)?.provider !== 'google')
          throw new HttpError(400, 'bad_request', 'Continue with Google to sign in');
        if (!deps.env.GOOGLE_CLIENT_ID || !deps.env.GOOGLE_CLIENT_SECRET)
          throw new HttpError(
            503,
            'not_configured',
            'Google sign-in is not configured on this server',
          );
      }
      const headers = fromNodeHeaders(req.headers);
      headers.set('x-forwarded-for', req.ip);
      const request = new Request(url.toString(), {
        method: req.method,
        headers,
        ...(req.body ? { body: JSON.stringify(req.body) } : {}),
      });
      // Resolve who is signing out before the session row is deleted, so their sockets can be closed.
      const signingOut = url.pathname.endsWith('/sign-out')
        ? await currentUser(deps, req).catch(() => null)
        : null;
      const response = await deps.auth.handler(request);
      reply.status(response.status);
      response.headers.forEach((value, key) => {
        if (key.toLowerCase() !== 'set-cookie') reply.header(key, value);
      });
      const cookies = response.headers.getSetCookie();
      if (cookies.length) reply.header('set-cookie', cookies);
      if (signingOut && response.ok) deps.hub.disconnectUser(signingOut.id);
      return reply.send(response.body ? await response.text() : null);
    },
  });

  app.get('/ws', { websocket: true }, async (socket, req) => {
    // Buffer messages that arrive while the session is being checked (clients subscribe on open).
    const early: string[] = [];
    const hold = (d: unknown) => early.length < 20 && early.push(String(d));
    socket.on('message', hold);
    const origin = req.headers.origin;
    if (origin && origin !== deps.env.NEXT_PUBLIC_APP_URL) {
      socket.close(4003, 'origin not allowed');
      return;
    }
    const session = await deps.auth.api
      .getSession({ headers: fromNodeHeaders(req.headers) })
      .catch(() => null);
    if (!session?.user) {
      socket.close(4001, 'sign in required');
      return;
    }
    socket.off('message', hold);
    deps.hub.attach(socket, { id: session.user.id, name: session.user.name }, early, {
      id: session.session.id,
      expiresAt: new Date(session.session.expiresAt),
    });
  });

  healthRoutes(app, deps);
  meRoutes(app, deps);
  tripRoutes(app, deps, opts.kick);
  planRoutes(app, deps, opts.kick);
  collabRoutes(app, deps, opts.kick);
  moneyRoutes(app, deps, opts.kick);
  travelRoutes(app, deps, opts.kick);
  jobRoutes(app, deps, opts.kick);
  discoverRoutes(app, deps);
  intakeRoutes(app, deps);
  itineraryRoutes(app, deps);
  editRoutes(app, deps);
  communityRoutes(app, deps, opts.kick);
  mediaRoutes(app, deps);
  recapRoutes(app, deps);

  return { app, deps };
}
