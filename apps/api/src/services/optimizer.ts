import { z } from 'zod';
import type { SolverProblem } from '@roamtwice/domain';

const ResultSchema = z.object({
  status: z.string().max(40),
  lever_ids: z.array(z.string().max(120)).max(64),
  wall_ms: z.number(),
});

export type SolverResult = z.infer<typeof ResultSchema>;

export interface Optimizer {
  solve(problem: SolverProblem): Promise<SolverResult>;
}

/**
 * Client for the optional OR-Tools service (services/optimizer). Only used when OPTIMIZER_URL is
 * set. It receives opaque lever effects (no names, places or ceilings) and its answer is always
 * revalidated by the deterministic engine before anyone sees it.
 */
export function createOptimizer(url: string | undefined, timeoutMs = 3000): Optimizer | null {
  if (!url) return null;
  const endpoint = new URL('/v1/repair', url).toString();
  return {
    async solve(problem) {
      const r = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ max_seconds: 2, ...problem }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!r.ok) throw new Error(`optimizer HTTP ${r.status}`);
      return ResultSchema.parse(await r.json());
    },
  };
}
