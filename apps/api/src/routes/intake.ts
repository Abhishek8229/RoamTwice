import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { interpretPrompt, mergeModelInterpretation } from '@roamtwice/domain';
import { requireUser, type AppDeps, accountLimit } from '../context';
import { parse } from '../lib/http';
import { proposeWithModel } from '../services/ai';

const InterpretSchema = z.object({ prompt: z.string().min(1).max(2000) }).strict();

/**
 * F01 intake with an optional model. The deterministic parser always runs; a configured model may
 * add quoted, low-confidence proposals that the traveler confirms. Any model failure, timeout or
 * quota falls back to the parser result with a stated reason.
 */
export function intakeRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/api/v1/intake/status', async () => ({
    model: deps.ai
      ? { available: true, provider: deps.ai.provider, model: deps.ai.modelId }
      : { available: false, reason: 'not_configured' },
    dailyLimit: deps.env.AI_MAX_REQUESTS_PER_USER_PER_DAY,
  }));

  app.post(
    '/api/v1/intake/interpret',
    { config: { rateLimit: accountLimit(deps, 20, '1 minute') } },
    async (req) => {
      const user = await requireUser(deps, req);
      const { prompt } = parse(InterpretSchema, req.body);
      const base = interpretPrompt(prompt);
      if (!deps.ai)
        return { interpretation: base, model: { used: false, reason: 'not_configured' } };

      const day = new Date().toISOString().slice(0, 10);
      const key = `ai:quota:${user.id}:${day}`;
      const used = await deps.redis.incr(key);
      if (used === 1) await deps.redis.expire(key, 2 * 86400);
      if (used > deps.env.AI_MAX_REQUESTS_PER_USER_PER_DAY)
        return { interpretation: base, model: { used: false, reason: 'quota' } };

      const started = Date.now();
      try {
        const proposal = await proposeWithModel(deps.ai, prompt);
        const merged = mergeModelInterpretation(prompt, base, proposal);
        req.log.info(
          {
            provider: deps.ai.provider,
            ms: Date.now() - started,
            accepted: merged.accepted.length,
            rejected: merged.rejected.length,
          },
          'intake model call',
        );
        return {
          interpretation: merged.interpretation,
          model: {
            used: true,
            provider: deps.ai.provider,
            accepted: merged.accepted,
            rejected: merged.rejected,
          },
        };
      } catch (err) {
        // Never echo the prompt or provider payloads into logs.
        req.log.warn(
          { provider: deps.ai.provider, ms: Date.now() - started, err: (err as Error).name },
          'intake model unavailable',
        );
        return { interpretation: base, model: { used: false, reason: 'unavailable' } };
      }
    },
  );
}
