import type { FastifyInstance } from 'fastify';
import { register } from '../lib/metrics';
import { safeEqual } from '../lib/crypto';
import type { AppDeps } from '../context';

export function healthRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/api/v1/health/live', async () => ({ status: 'ok' }));

  app.get('/api/v1/health/ready', async (_req, reply) => {
    const checks: Record<string, 'ok' | 'fail'> = {};
    try {
      await deps.db.$queryRaw`SELECT 1`;
      checks.database = 'ok';
    } catch {
      checks.database = 'fail';
    }
    try {
      checks.redis = (await deps.redis.ping()) === 'PONG' ? 'ok' : 'fail';
    } catch {
      checks.redis = 'fail';
    }
    checks.storage = (await deps.storage.ping()) ? 'ok' : 'fail';
    const ready = checks.database === 'ok' && checks.redis === 'ok';
    return reply.status(ready ? 200 : 503).send({ status: ready ? 'ready' : 'degraded', checks });
  });

  // Protected Prometheus metrics (no traveler identifiers in labels).
  app.get('/api/v1/metrics', async (req, reply) => {
    const auth = req.headers.authorization ?? '';
    if (!deps.env.METRICS_TOKEN || !safeEqual(auth, `Bearer ${deps.env.METRICS_TOKEN}`))
      return reply.status(404).send();
    reply.header('content-type', register.contentType);
    return register.metrics();
  });
}
