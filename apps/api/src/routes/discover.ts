import { accountLimit } from '../context';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { DiscoverSchema } from '@roamtwice/contracts';
import {
  assessDiscovery,
  interpretPrompt,
  OBJECTIVES,
  pickSurprise,
  resolveTimeWindow,
  toInstant,
  toLocal,
  rankDestinations,
  type GroupTraveler,
  type Mode,
} from '@roamtwice/domain';
import {
  DISCOVERY_CANDIDATES,
  DISCOVERY_ORIGINS,
  DISCOVERY_WEEK,
  GROUP_INTERESTS,
  GROUP_PROMPT,
  GROUP_ZONE,
  ORIGIN_CENTRES,
  discoveryParty,
} from '@roamtwice/fixtures';
import type { AppDeps } from '../context';
import { parse } from '../lib/http';

/** Supported corridors in the local dataset. Everything else is reported as a coverage gap. */
export const COVERAGE = {
  origins: [...DISCOVERY_ORIGINS],
  destinations: DISCOVERY_CANDIDATES.map((c) => ({
    id: c.id,
    name: c.name,
    region: c.region,
    lngLat: c.lngLat,
  })),
  dataset: 'RoamTwice sample corridors (synthetic estimates, February 2027)',
  week: DISCOVERY_WEEK,
  live: false,
};

/** Discovery-mode inputs that are local to this route (the shared schema stays unchanged). */
const DiscoverModesSchema = DiscoverSchema.extend({
  /** Surprise seed: the same request and seed always pick the same destination. */
  surprise: z.number().int().min(1).max(1_000_000_000).optional(),
});

const weekdayName = (d: string) => d.charAt(0).toUpperCase() + d.slice(1);

export function discoverRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/api/v1/discover/coverage', async () => ({
    coverage: COVERAGE,
    examplePrompt: GROUP_PROMPT,
  }));

  app.post(
    '/api/v1/discover',
    { config: { rateLimit: accountLimit(deps, 60, '1 minute') } },
    async (req) => {
      const body = parse(DiscoverModesSchema, req.body ?? {});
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
      // The reference group keeps its named friends; any other party gets each origin's sample journeys.
      const party = discoveryParty(interpretation.origins.map((o) => o.value));
      let travelers: GroupTraveler[] = party.travelers;
      // A stated available-time window replaces the sample availability for everyone.
      const window = interpretation.timeWindow
        ? resolveTimeWindow(interpretation.timeWindow.value, DISCOVERY_WEEK.start, GROUP_ZONE)
        : null;
      if (window)
        travelers = travelers.map((t) => ({
          ...t,
          earliestDepart: window.start,
          returnDeadline: window.end,
        }));
      // Outside the reference group, an "avoid overnight X" in the request applies to everyone.
      const avoid = interpretation.constraints.find((c) => c.value.type === 'avoid_mode');
      const avoidMode = avoid?.value.detail.startsWith('overnight ')
        ? avoid.value.detail.replace('overnight ', '')
        : null;
      if (!party.canonical && avoidMode && ['bus', 'train', 'flight'].includes(avoidMode))
        travelers = travelers.map((t) => ({ ...t, avoidOvernight: [avoidMode as Mode] }));
      for (const o of body.overrides) {
        travelers = travelers.map((t) =>
          t.id === o.travelerId ? { ...t, returnDeadline: Date.parse(o.returnDeadline) } : t,
        );
      }
      // Answers from the intake questions.
      if (body.returnBy)
        travelers = travelers.map((t) => {
          const local = toLocal(t.returnDeadline, GROUP_ZONE);
          const answered = toInstant(
            { date: local.date, time: body.returnBy!, zone: GROUP_ZONE },
            'compatible',
          );
          // An answer can tighten a stated available-time window but never extend it.
          return { ...t, returnDeadline: window ? Math.min(answered, window.end) : answered };
        });
      const preferredAvoid =
        body.avoidHard === false
          ? Object.fromEntries(travelers.map((t) => [t.id, t.avoidOvernight ?? []]))
          : null;
      if (preferredAvoid) travelers = travelers.map((t) => ({ ...t, avoidOvernight: [] }));
      const interests = interpretation.interests.length
        ? interpretation.interests.map((i) => i.value)
        : party.canonical
          ? GROUP_INTERESTS
          : [];
      const budget = interpretation.budgetPerPerson?.value.amountMinor;
      const rank = (objective: (typeof OBJECTIVES)[number]) =>
        rankDestinations(
          {
            travelers,
            interests,
            objective,
            zone: GROUP_ZONE,
            budgets: budget ? Object.fromEntries(travelers.map((t) => [t.id, budget])) : undefined,
            budgetCovers: body.budgetCovers,
          },
          party.candidates,
        );
      const results = rank(body.objective);
      const alternates = OBJECTIVES.filter((o) => o !== body.objective).map((o) => ({
        objective: o,
        top: rank(o).find((r) => r.feasible)?.candidateId ?? null,
      }));
      const assessment = assessDiscovery(results, party.candidates, {
        zone: GROUP_ZONE,
        travelers,
        budgetPerPersonMinor: budget ?? null,
        budgetCovers: body.budgetCovers,
        currency: 'INR',
        window,
      });
      return {
        interpretation,
        coverage: COVERAGE,
        supported: true,
        sample: true,
        objective: body.objective,
        party: { canonical: party.canonical, size: travelers.length },
        travelers: travelers.map((t) => ({
          id: t.id,
          name: t.name,
          earliestDepart: t.earliestDepart,
          returnDeadline: t.returnDeadline,
          avoidOvernight: t.avoidOvernight ?? [],
          prefersToAvoidOvernight: preferredAvoid?.[t.id] ?? [],
          // City centre of the origin for the map (never a home address).
          origin: originOf(t.name),
        })),
        answers: {
          returnBy: body.returnBy ?? null,
          avoidOvernight: body.avoidHard === false ? 'preference' : 'hard',
          budgetCovers: body.budgetCovers ?? 'door_to_door',
        },
        candidates: party.candidates.map((c) => ({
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
        discovery: {
          budgetFirst: interpretation.budgetFirst ?? null,
          budgetPerPersonMinor: budget ?? null,
          window: window
            ? {
                ...window,
                span: interpretation.timeWindow!.span,
                assumptions: interpretation.timeWindow!.value.assumptions,
                anchor: `The sample corridors cover ${DISCOVERY_WEEK.label}, so your ${weekdayName(interpretation.timeWindow!.value.start.weekday)} is read in that week.`,
              }
            : null,
          rules: assessment.rules,
          order: assessment.order,
          assessments: assessment.assessments,
          surprise: body.surprise === undefined ? null : pickSurprise(assessment, body.surprise),
        },
      };
    },
  );
}

function originOf(name: string): { city: string; lngLat: readonly [number, number] } | null {
  const city = /\((\w+)\)/.exec(name)?.[1];
  const lngLat = city ? ORIGIN_CENTRES[city] : undefined;
  return city && lngLat ? { city, lngLat } : null;
}
