import type { FastifyInstance } from 'fastify';
import { DiscoverSchema } from '@roamtwice/contracts';
import {
  interpretPrompt,
  OBJECTIVES,
  rankDestinations,
  type GroupTraveler,
} from '@roamtwice/domain';
import {
  GROUP_CANDIDATES,
  GROUP_INTERESTS,
  GROUP_PROMPT,
  GROUP_TRAVELERS,
  GROUP_ZONE,
} from '@roamtwice/fixtures';
import type { AppDeps } from '../context';
import { parse } from '../lib/http';

/** Supported corridors in the local dataset. Everything else is reported as a coverage gap. */
export const COVERAGE = {
  origins: ['Delhi', 'Lucknow', 'Jaipur'],
  destinations: GROUP_CANDIDATES.map((c) => ({
    id: c.id,
    name: c.name,
    region: c.region,
    lngLat: c.lngLat,
  })),
  dataset: 'RoamTwice sample corridors (synthetic estimates, February 2027)',
  live: false,
};

export function discoverRoutes(app: FastifyInstance, _deps: AppDeps) {
  app.get('/api/v1/discover/coverage', async () => ({
    coverage: COVERAGE,
    examplePrompt: GROUP_PROMPT,
  }));

  app.post(
    '/api/v1/discover',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req) => {
      const body = parse(DiscoverSchema, req.body ?? {});
      const prompt = body.prompt ?? GROUP_PROMPT;
      const interpretation = interpretPrompt(prompt);
      const wanted = interpretation.origins.map((o) => o.value.city);
      const unsupported = wanted.filter((c) => !COVERAGE.origins.includes(c));
      const covered = wanted.length > 0 && unsupported.length === 0;
      if (!covered) {
        return {
          interpretation,
          coverage: COVERAGE,
          supported: false,
          message:
            wanted.length === 0
              ? 'Tell us where everyone starts so we can compare door-to-door options.'
              : `Our local dataset does not cover ${unsupported.join(', ')} yet. You can still plan manually with your own quotes, or try the sample corridors.`,
          results: [],
        };
      }
      // Map the interpreted origin groups onto the sample travelers (Delhi ×3, Lucknow, Jaipur).
      let travelers: GroupTraveler[] = GROUP_TRAVELERS;
      for (const o of body.overrides) {
        travelers = travelers.map((t) =>
          t.id === o.travelerId ? { ...t, returnDeadline: Date.parse(o.returnDeadline) } : t,
        );
      }
      const interests = interpretation.interests.length
        ? interpretation.interests.map((i) => i.value)
        : GROUP_INTERESTS;
      const budget = interpretation.budgetPerPerson?.value.amountMinor;
      const rank = (objective: (typeof OBJECTIVES)[number]) =>
        rankDestinations(
          {
            travelers,
            interests,
            objective,
            zone: GROUP_ZONE,
            budgets: budget ? Object.fromEntries(travelers.map((t) => [t.id, budget])) : undefined,
          },
          GROUP_CANDIDATES,
        );
      const results = rank(body.objective);
      const alternates = OBJECTIVES.filter((o) => o !== body.objective).map((o) => ({
        objective: o,
        top: rank(o).find((r) => r.feasible)?.candidateId ?? null,
      }));
      return {
        interpretation,
        coverage: COVERAGE,
        supported: true,
        sample: true,
        objective: body.objective,
        travelers: travelers.map((t) => ({
          id: t.id,
          name: t.name,
          earliestDepart: t.earliestDepart,
          returnDeadline: t.returnDeadline,
          avoidOvernight: t.avoidOvernight ?? [],
        })),
        candidates: GROUP_CANDIDATES.map((c) => ({
          id: c.id,
          name: c.name,
          region: c.region,
          lngLat: c.lngLat,
          tags: c.tags,
          weatherConfidence: c.weatherConfidence,
          provenance: c.provenance,
          options: c.options,
        })),
        results,
        alternates,
      };
    },
  );
}
