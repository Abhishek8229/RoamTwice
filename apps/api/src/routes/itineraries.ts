import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { errors } from '@roamtwice/contracts';
import {
  explainAlternative,
  generateAlternatives,
  rankDestinations,
  toLocal,
  type GenerateTraveler,
  type ItineraryStyle,
} from '@roamtwice/domain';
import {
  CATALOG_ATTRIBUTION,
  CATALOG_GENERATED_AT,
  DESTINATION_CATALOGS,
  GROUP_CANDIDATES,
  GROUP_INTERESTS,
  GROUP_TRAVELERS,
  GROUP_ZONE,
  ORIGIN_CENTRES,
  catalogFor,
} from '@roamtwice/fixtures';
import { currentUser, type AppDeps, accountLimit } from '../context';
import { profileConstraints } from '../services/trips';
import { parse } from '../lib/http';

const GenerateSchema = z
  .object({
    destinationId: z.string().min(2).max(40),
    startDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    days: z.number().int().min(1).max(14).optional(),
    interests: z.array(z.string().max(30)).max(10).default([]),
    /** Use the sample group from the destination comparison (multi-origin, chosen journeys). */
    group: z.boolean().default(false),
    travelers: z
      .array(z.object({ name: z.string().min(1).max(80) }))
      .max(12)
      .default([]),
    styles: z
      .array(z.enum(['balanced', 'relaxed', 'packed', 'budget']))
      .min(1)
      .max(4)
      .default(['balanced', 'relaxed', 'packed', 'budget']),
  })
  .strict();

/**
 * F01 generation: a small set of validated alternatives built from real OpenStreetMap places.
 * Read-only (nothing is saved); the traveler picks one and creates a trip from it.
 */
export function itineraryRoutes(app: FastifyInstance, deps: AppDeps) {
  app.get('/api/v1/itineraries/coverage', async () => ({
    attribution: CATALOG_ATTRIBUTION,
    generatedAt: CATALOG_GENERATED_AT,
    destinations: DESTINATION_CATALOGS.map((d) => ({
      id: d.id,
      name: d.name,
      places: d.pois.length,
      center: d.center,
    })),
  }));

  app.post(
    '/api/v1/itineraries/generate',
    { config: { rateLimit: accountLimit(deps, 30, '1 minute') } },
    async (req) => {
      const body = parse(GenerateSchema, req.body ?? {});
      const catalog = catalogFor(body.destinationId);
      if (!catalog)
        throw errors.notFound(
          `We do not have places for "${body.destinationId}" yet. Covered: ${DESTINATION_CATALOGS.map((d) => d.name).join(', ')}.`,
        );

      let travelers: GenerateTraveler[];
      let startDate = body.startDate;
      let days = body.days;
      let interests = body.interests;
      let groupNote: string | null = null;
      if (body.group) {
        const candidate = GROUP_CANDIDATES.find((c) => c.id === catalog.id);
        if (!candidate)
          throw errors.badRequest('The sample group only compares Rishikesh, Mussoorie and Kasol');
        const ranked = rankDestinations(
          {
            travelers: GROUP_TRAVELERS,
            interests: GROUP_INTERESTS,
            objective: 'most_shared_time',
            zone: GROUP_ZONE,
          },
          [candidate],
        )[0]!;
        if (!ranked.feasible)
          throw errors.conflict(
            `No workable journeys for everyone: ${ranked.blockers.map((b) => b.reason).join('; ')}`,
          );
        const opt = (id: string) => candidate.options.find((o) => o.id === id)!;
        travelers = GROUP_TRAVELERS.map((t) => {
          const ch = ranked.choices.find((c) => c.travelerId === t.id)!;
          const city = /\((\w+)\)/.exec(t.name)?.[1] ?? 'Delhi';
          return {
            id: t.id,
            name: t.name.replace(/\s*\(.*\)/, ''),
            origin: { name: city, lngLat: ORIGIN_CENTRES[city] ?? ORIGIN_CENTRES.Delhi! },
            out: opt(ch.outId),
            back: opt(ch.backId),
          };
        });
        const arrive = Math.min(...ranked.choices.map((c) => c.arrive));
        const leave = Math.max(...ranked.choices.map((c) => c.leave));
        const firstOut = Math.min(...travelers.map((t) => t.out!.legs[0]!.depart));
        startDate = toLocal(Math.min(firstOut, arrive), catalog.zone).date;
        const end = toLocal(leave, catalog.zone).date;
        days = Math.round((Date.parse(end) - Date.parse(startDate)) / 864e5) + 1;
        interests = interests.length ? interests : GROUP_INTERESTS;
        groupNote = `Built around each friend's fastest workable journeys (${ranked.reasons[0] ?? 'shared time first'}).`;
      } else {
        if (!startDate) throw errors.badRequest('Choose the first day of the trip');
        days = days ?? 2;
        const names = body.travelers.length ? body.travelers : [{ name: 'Me' }];
        travelers = names.map((t, i) => ({ id: `t-${i + 1}`, name: t.name }));
        // A signed-in planner's saved limits shape their own days (walking, sitting, free time).
        const me = await currentUser(deps, req);
        if (me) {
          const p = await profileConstraints(deps.db, me.id);
          travelers[0] = {
            ...travelers[0]!,
            ...(p.maxWalkMinPerDay ? { maxWalkMinPerDay: p.maxWalkMinPerDay } : {}),
            ...(p.maxContinuousSittingMin
              ? { maxContinuousSittingMin: p.maxContinuousSittingMin }
              : {}),
            ...(p.restMinPerDay ? { restMinPerDay: p.restMinPerDay } : {}),
          };
        }
      }

      const alts = generateAlternatives(
        {
          catalog,
          attribution: CATALOG_ATTRIBUTION,
          startDate: startDate!,
          days: days!,
          currency: 'INR',
          travelers,
          interests,
        },
        body.styles as ItineraryStyle[],
      );
      const base = alts[0]!;
      return {
        destination: { id: catalog.id, name: catalog.name },
        startDate,
        days,
        groupNote,
        attribution: CATALOG_ATTRIBUTION,
        alternatives: alts.map((a) => ({
          style: a.style,
          label: a.label,
          metrics: a.metrics,
          differences: a === base ? [] : explainAlternative(a, base),
          plan: a.plan,
          issues: a.evaluation.issues
            .filter((i) => i.severity === 'hard' || i.ruleId === 'R-PLACE-CLOSED')
            .map((i) => ({ ruleId: i.ruleId, message: i.message })),
        })),
      };
    },
  );
}
