import { evaluate, type EngineResult } from './engine';
import { addDays, toLocal } from './time';
import type {
  Charge,
  LngLat,
  Mode,
  OpeningHours,
  OpeningRule,
  Place,
  PlaceKind,
  PlanDocument,
  PlanEvent,
  Traveler,
} from './plan';
import type { Provenance } from './provenance';
import type { JourneyOption } from './ranking';

/**
 * Deterministic itinerary generation (F01, model-free). Builds a small set of distinct, validated
 * alternatives from a destination catalog of real places (OpenStreetMap). Distances, durations and
 * travel times are labelled estimates; prices are never invented: they stay unknown until someone
 * adds a quote. Every alternative is evaluated by the engine before it is offered.
 */

export interface CatalogPoi {
  readonly id: string;
  readonly osm: string;
  readonly name: string;
  readonly kind: 'attraction' | 'viewpoint' | 'food' | 'cafe' | 'market' | 'outdoor';
  readonly lngLat: readonly [number, number];
  readonly tags: readonly string[];
  readonly category: string;
  readonly wikidata: string | null;
  readonly openingHours: string | null;
}

export interface DestinationCatalog {
  readonly id: string;
  readonly name: string;
  readonly zone: string;
  readonly center: readonly [number, number];
  readonly bbox: readonly [number, number, number, number];
  readonly stay: { readonly name: string; readonly lngLat: readonly [number, number] };
  readonly pois: readonly CatalogPoi[];
}

export type ItineraryStyle = 'balanced' | 'relaxed' | 'packed' | 'budget';

export const STYLE_LABEL: Record<ItineraryStyle, string> = {
  balanced: 'Balanced',
  relaxed: 'Relaxed',
  packed: 'Adventure-packed',
  budget: 'Budget-friendly',
};

interface StyleRules {
  readonly dayStart: string;
  readonly sightsPerDay: number;
  readonly durationFactor: number;
  readonly walkKm: number;
  readonly restAfterLunchMin: number;
  readonly prefer: readonly string[];
  readonly preferFree: boolean;
  readonly mode: Mode;
}

const RULES: Record<ItineraryStyle, StyleRules> = {
  balanced: {
    dayStart: '09:30',
    sightsPerDay: 4,
    durationFactor: 1,
    walkKm: 1.2,
    restAfterLunchMin: 0,
    prefer: [],
    preferFree: false,
    mode: 'cab',
  },
  relaxed: {
    dayStart: '10:00',
    sightsPerDay: 3,
    durationFactor: 1.25,
    walkKm: 0.8,
    restAfterLunchMin: 60,
    prefer: ['peaceful', 'nature'],
    preferFree: false,
    mode: 'cab',
  },
  packed: {
    dayStart: '08:00',
    sightsPerDay: 6,
    durationFactor: 0.85,
    walkKm: 1.5,
    restAfterLunchMin: 0,
    prefer: ['adventure', 'mountains', 'nature'],
    preferFree: false,
    mode: 'cab',
  },
  budget: {
    dayStart: '09:30',
    sightsPerDay: 4,
    durationFactor: 1,
    walkKm: 2,
    restAfterLunchMin: 0,
    prefer: [],
    preferFree: true,
    mode: 'auto',
  },
};

/** Typical visit length by OSM category (minutes). Labelled as estimates in the plan. */
const VISIT_MIN: Record<string, number> = {
  museum: 100,
  gallery: 75,
  fort: 120,
  castle: 120,
  palace: 105,
  monument: 45,
  memorial: 40,
  temple: 40,
  place_of_worship: 40,
  archaeological_site: 75,
  ruins: 60,
  viewpoint: 45,
  peak: 60,
  park: 60,
  garden: 60,
  nature_reserve: 90,
  waterfall: 75,
  beach: 90,
  market: 75,
  marketplace: 75,
  mall: 75,
  zoo: 150,
  theme_park: 180,
  attraction: 60,
};
/** Categories usually free or cheap to enter (preferred by the budget style). */
const LIKELY_FREE = new Set([
  'viewpoint',
  'peak',
  'park',
  'garden',
  'temple',
  'place_of_worship',
  'market',
  'marketplace',
  'monument',
  'memorial',
  'beach',
  'waterfall',
]);

const round5 = (n: number) => Math.max(5, Math.round(n / 5) * 5);

export function haversineKm(a: readonly [number, number], b: readonly [number, number]): number {
  const R = 6371;
  const dLat = ((b[1] - a[1]) * Math.PI) / 180;
  const dLng = ((b[0] - a[0]) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a[1] * Math.PI) / 180) * Math.cos((b[1] * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

const DAY_KEYS: Record<string, number> = { Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6, Su: 7 };

/**
 * Parse the simple, common subset of OSM opening_hours ("Mo-Su 09:00-17:00; Fr off",
 * "09:00-18:00", "24/7"). Anything else returns null: hours unknown, which the engine reports.
 */
export function parseOsmHours(
  raw: string | null,
  provenance: Provenance,
): OpeningHours | null | undefined {
  if (!raw) return null;
  const s = raw.trim();
  if (s === '24/7') return undefined;
  const rules: OpeningRule[] = [];
  const closedDays = new Set<number>();
  for (const part of s
    .split(';')
    .map((x) => x.trim())
    .filter(Boolean)) {
    const m =
      /^(?:((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?(?:,(?:Mo|Tu|We|Th|Fr|Sa|Su)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?)*)\s+)?((?:\d{2}:\d{2}-\d{2}:\d{2})(?:,\d{2}:\d{2}-\d{2}:\d{2})*|off|closed)$/.exec(
        part,
      );
    if (!m) return null;
    const days: number[] = [];
    if (m[1])
      for (const range of m[1].split(',')) {
        const [a, b] = range.split('-') as [string, string | undefined];
        const from = DAY_KEYS[a]!;
        const to = b ? DAY_KEYS[b]! : from;
        for (let d = from; ; d = (d % 7) + 1) {
          days.push(d);
          if (d === to) break;
        }
      }
    if (m[2] === 'off' || m[2] === 'closed') {
      for (const d of days.length ? days : [1, 2, 3, 4, 5, 6, 7]) closedDays.add(d);
      continue;
    }
    for (const span of m[2]!.split(',')) {
      const [open, close] = span.split('-') as [string, string];
      const closeFixed =
        close <= open ? `${Number(close.slice(0, 2)) + 24}${close.slice(2)}` : close;
      rules.push({ ...(days.length ? { days } : {}), open, close: closeFixed });
    }
  }
  if (!rules.length) return null;
  const effective = closedDays.size
    ? rules.map((r) => ({
        ...r,
        days: (r.days ?? [1, 2, 3, 4, 5, 6, 7]).filter((d) => !closedDays.has(d)),
      }))
    : rules;
  return { rules: effective, provenance };
}

export interface GenerateTraveler {
  readonly id: string;
  readonly name: string;
  readonly color?: string;
  /** Where this traveler starts, if they travel to the destination as part of the plan. */
  readonly origin?: { readonly name: string; readonly lngLat: readonly [number, number] };
  /** Chosen door-to-door options (from the destination comparison), if any. */
  readonly out?: JourneyOption;
  readonly back?: JourneyOption;
  readonly maxWalkMinPerDay?: number;
  readonly maxContinuousSittingMin?: number;
  /** Free time wanted each day (from the traveler's profile); the plan keeps a rest stop for it. */
  readonly restMinPerDay?: number;
}

export interface GenerateRequest {
  readonly catalog: DestinationCatalog;
  readonly attribution: string;
  readonly style: ItineraryStyle;
  readonly startDate: string;
  readonly days: number;
  readonly currency: string;
  readonly travelers: readonly GenerateTraveler[];
  readonly interests: readonly string[];
  readonly title?: string;
  /** Places already used by another alternative; lightly discouraged so options differ. */
  readonly avoid?: ReadonlySet<string>;
}

export interface GeneratedItinerary {
  readonly style: ItineraryStyle;
  readonly label: string;
  readonly plan: PlanDocument;
  readonly evaluation: EngineResult;
  readonly metrics: {
    readonly stops: number;
    readonly experienceMin: number;
    readonly walkMin: number;
    readonly transfers: number;
    readonly hardIssues: number;
    readonly unknownPrices: number;
    readonly hoursUnknown: number;
  };
  readonly placeIds: readonly string[];
}

const COLORS = [
  '#ff6b4a',
  '#ffc145',
  '#4ad6a7',
  '#5aa9ff',
  '#c38bff',
  '#ff8fc7',
  '#9be15d',
  '#ffd166',
];

/** OSM names are sometimes all capitals; show them in title case. */
function tidyName(s: string): string {
  return /[a-z]/.test(s) ? s : s.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}

function slug(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
}

function buildItinerary(
  req: GenerateRequest,
  cuts: Readonly<Record<string, number>>,
  banned: ReadonlySet<string>,
): GeneratedItinerary {
  const R = RULES[req.style];
  const cat = req.catalog;
  const Z = cat.zone;
  const osmProv: Provenance = {
    label: 'estimated',
    source: req.attribution,
    note: 'Location and name from OpenStreetMap; visit length is a RoamTwice estimate.',
  };
  const est = (note: string): Provenance => ({
    label: 'estimated',
    source: 'RoamTwice estimate',
    note,
  });
  const unknownPrice: Provenance = {
    label: 'unknown',
    source: 'Not priced yet',
    note: 'Add a quote or the price you paid; RoamTwice never invents prices.',
  };

  const stay: Place = {
    id: 'stay',
    name: cat.stay.name,
    kind: 'stay',
    lngLat: cat.stay.lngLat as LngLat,
    zone: Z,
    provenance: est('Central area of the destination; choose your actual stay and update it.'),
  };
  const places: Place[] = [stay];
  const placeOf = (poi: CatalogPoi): Place => {
    const id = poi.id;
    let p = places.find((x) => x.id === id);
    if (!p) {
      const kind: PlaceKind = poi.kind === 'outdoor' ? 'outdoor' : poi.kind;
      p = {
        id,
        name: tidyName(poi.name),
        kind,
        lngLat: poi.lngLat as LngLat,
        zone: Z,
        ...(poi.kind === 'outdoor' || poi.kind === 'viewpoint' ? { outdoor: true } : {}),
        hours: parseOsmHours(poi.openingHours, {
          ...osmProv,
          note: 'Opening hours from OpenStreetMap; check before you go.',
        }),
        provenance: osmProv,
      };
      places.push(p);
    }
    return p;
  };

  const travelers: Traveler[] = req.travelers.map((t, i) => {
    let originPlaceId = 'stay';
    if (t.origin) {
      originPlaceId = `origin-${slug(t.origin.name)}`;
      if (!places.some((p) => p.id === originPlaceId))
        places.push({
          id: originPlaceId,
          name: t.origin.name,
          kind: 'city',
          lngLat: t.origin.lngLat as LngLat,
          zone: Z,
          provenance: est('City centre'),
        });
    }
    return {
      id: t.id,
      name: t.name,
      color: t.color ?? COLORS[i % COLORS.length]!,
      originPlaceId,
      ...(t.maxWalkMinPerDay ? { maxWalkMinPerDay: t.maxWalkMinPerDay } : {}),
      ...(t.maxContinuousSittingMin ? { maxContinuousSittingMin: t.maxContinuousSittingMin } : {}),
      ...(t.restMinPerDay ? { restMinPerDay: t.restMinPerDay } : {}),
    };
  });
  const everyone = travelers.map((t) => t.id);
  // Shared days keep enough rest for whoever wants the most free time.
  const restMin = Math.max(R.restAfterLunchMin, ...req.travelers.map((t) => t.restMinPerDay ?? 0));

  // Score sights for this style and the group's interests.
  const interests = new Set([...req.interests, ...R.prefer]);
  const sights = cat.pois.filter(
    (p) => p.kind !== 'food' && p.kind !== 'cafe' && !banned.has(p.id),
  );
  const food = cat.pois.filter(
    (p) => (p.kind === 'food' || p.kind === 'cafe') && !banned.has(p.id),
  );
  const score = (p: CatalogPoi) =>
    p.tags.filter((t) => interests.has(t)).length * 3 +
    (p.wikidata ? 2 : 0) +
    (R.prefer.some((x) => p.tags.includes(x)) ? 2 : 0) +
    (R.preferFree && LIKELY_FREE.has(p.category) ? 3 : 0) -
    (req.avoid?.has(p.id) ? 2 : 0) -
    (p.openingHours ? 0 : 0.5);
  const ranked = [...sights].sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
  const used = new Set<string>();

  const events: PlanEvent[] = [];
  const charges: Charge[] = [];
  const days = Array.from({ length: req.days }, (_, i) => {
    const date = addDays(req.startDate, i);
    return {
      id: `day-${i + 1}`,
      date,
      label: new Date(`${date}T12:00:00Z`).toLocaleDateString('en-IN', {
        weekday: 'long',
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      }),
      startTime: R.dayStart,
    };
  });

  const move = (
    dayId: string,
    from: Place,
    to: Place,
    after: string | null,
    who: readonly string[],
  ): PlanEvent => {
    const km = haversineKm(from.lngLat, to.lngLat) * 1.4;
    const walking = km <= R.walkKm;
    const durationMin = walking ? round5((km / 4.5) * 60) : round5(10 + (km / 20) * 60);
    return {
      id: `${dayId}-to-${to.id}-${events.length}`,
      dayId,
      kind: 'transit',
      title: walking ? `Walk to ${to.name}` : `${R.mode === 'auto' ? 'Auto' : 'Cab'} to ${to.name}`,
      fromPlaceId: from.id,
      toPlaceId: to.id,
      mode: walking ? 'walk' : R.mode,
      attendees: who,
      after: after ? [after] : [],
      durationMin,
      provenance: est(
        walking
          ? `${km.toFixed(1)} km on foot at 4.5 km/h (straight line × 1.4)`
          : `${km.toFixed(1)} km by road at 20 km/h plus 10 min (straight line × 1.4)`,
      ),
    };
  };

  // Multi-origin arrival and departure from the chosen door-to-door options, one fixed journey
  // event each (legs joined; transfers inside the journey are part of its duration).
  const journey = (t: GenerateTraveler, o: JourneyOption, kind: 'arrive' | 'depart') => {
    const first = o.legs[0]!;
    const last = o.legs[o.legs.length - 1]!;
    const start = toLocal(first.depart, Z);
    const dayIdx = days.findIndex((d) => d.date === start.date);
    const dayId = days[dayIdx < 0 ? (kind === 'arrive' ? 0 : days.length - 1) : dayIdx]!.id;
    const modes = [...new Set(o.legs.map((l) => l.mode))];
    const known = o.legs.every((l) => l.costMinor !== null);
    const origin = travelers.find((x) => x.id === t.id)!.originPlaceId;
    return {
      event: {
        id: `${kind}-${t.id}`,
        dayId,
        kind: 'transit' as const,
        title: `${modes.map((m) => m.charAt(0).toUpperCase() + m.slice(1)).join(' + ')} ${first.fromName} → ${last.toName}`,
        fromPlaceId: kind === 'arrive' ? origin : 'stay',
        toPlaceId: kind === 'arrive' ? 'stay' : origin,
        mode: [...o.legs].sort((x, y) => y.arrive - y.depart - (x.arrive - x.depart))[0]!.mode,
        attendees: [t.id],
        after: [] as string[],
        fixedStart: start.time,
        durationMin: Math.round((last.arrive - first.depart) / 60000),
        provenance: first.provenance,
      },
      cost: known ? o.legs.reduce((sum, l) => sum + (l.costMinor ?? 0), 0) : null,
    };
  };
  const addJourneyCharge = (eventId: string, title: string, who: string, cost: number | null) =>
    charges.push({
      id: `ch-${eventId}`,
      title,
      category: 'transport',
      amount: cost === null ? null : { amountMinor: cost, currency: req.currency },
      basis: 'per_person',
      beneficiaries: [who],
      eventId,
      paidAt: 'event',
      status: 'estimate',
      provenance:
        cost === null
          ? unknownPrice
          : { label: 'estimated', source: 'Door-to-door option (estimate)' },
    });
  let firstAfter: string | null = null;
  const arrivals: string[] = [];
  for (const t of req.travelers) {
    if (!t.out) continue;
    const j = journey(t, t.out, 'arrive');
    events.push(j.event);
    addJourneyCharge(j.event.id, j.event.title, t.id, j.cost);
    arrivals.push(j.event.id);
  }
  if (arrivals.length) {
    const meet: PlanEvent = {
      id: 'meet-at-stay',
      // Everyone meets on the day the last person arrives.
      dayId:
        days[
          Math.max(
            ...arrivals.map((id) =>
              days.findIndex((d) => d.id === events.find((e) => e.id === id)!.dayId),
            ),
          )
        ]!.id,
      kind: 'meet',
      title: 'Everyone meets at the stay',
      placeId: 'stay',
      attendees: everyone,
      after: arrivals,
      durationMin: 30,
      provenance: est('Meeting point'),
    };
    events.push(meet);
    firstAfter = meet.id;
  }

  for (const [d, day] of days.entries()) {
    const isLast = d === days.length - 1;
    const meetDay = arrivals.length ? events.find((e) => e.id === 'meet-at-stay')!.dayId : null;
    const isMeetDay = meetDay === day.id;
    let after: string | null = isMeetDay ? firstAfter : null;
    let here: Place = stay;
    // Fit the day around fixed journeys: start after everyone arrives, stop well before departures.
    const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
    let from = toMin(R.dayStart);
    let until = 20 * 60;
    if (isMeetDay) {
      const arr = events
        .filter((e) => arrivals.includes(e.id) && e.dayId === day.id)
        .map((e) => toMin(e.fixedStart!) + (e.durationMin ?? 0));
      if (arr.length) from = Math.max(from, Math.max(...arr) + 45);
    }
    if (isLast) {
      const deps = req.travelers
        .filter((t) => t.back)
        .map((t) => toLocal(t.back!.legs[0]!.depart, Z))
        .filter((l) => l.date === day.date)
        .map((l) => toMin(l.time));
      if (deps.length) until = Math.min(until, Math.min(...deps) - 90);
    }
    const meetIdx = arrivals.length
      ? days.findIndex((x) => x.id === events.find((e) => e.id === 'meet-at-stay')!.dayId)
      : 0;
    const perSight = 60 * R.durationFactor + 30;
    const usable = until - from - 60 - restMin;
    // Before everyone has arrived there is no shared sightseeing.
    const quota =
      d < meetIdx
        ? 0
        : Math.min(R.sightsPerDay, Math.floor(usable / perSight)) - (cuts[day.id] ?? 0);

    // Pick an anchor (best remaining sight) and fill the day with its neighbours.
    const remaining = quota > 0 ? ranked.filter((p) => !used.has(p.id)) : [];
    const anchor = remaining[0];
    const dayPicks = anchor
      ? [
          anchor,
          ...remaining
            .slice(1)
            .filter((p) => haversineKm(p.lngLat, anchor.lngLat) <= (R.walkKm > 1.5 ? 6 : 5))
            .slice(0, quota - 1),
        ]
      : [];
    // Visit order: nearest neighbour from the stay.
    const ordered: CatalogPoi[] = [];
    let cursor = stay.lngLat as readonly [number, number];
    const pool = [...dayPicks];
    while (pool.length) {
      pool.sort((a, b) => haversineKm(cursor, a.lngLat) - haversineKm(cursor, b.lngLat));
      const next = pool.shift()!;
      ordered.push(next);
      cursor = next.lngLat;
    }
    const lunchAfter = Math.max(1, Math.ceil(ordered.length / 2));
    for (const [i, poi] of ordered.entries()) {
      used.add(poi.id);
      const place = placeOf(poi);
      const t = move(day.id, here, place, after, everyone);
      events.push(t);
      const visit: PlanEvent = {
        id: `${day.id}-${poi.id}`,
        dayId: day.id,
        kind: 'activity',
        title: tidyName(poi.name),
        placeId: place.id,
        attendees: everyone,
        after: [t.id],
        durationMin: round5((VISIT_MIN[poi.category] ?? 60) * R.durationFactor),
        experience: true,
        optional: i === ordered.length - 1 && ordered.length > 2,
        weatherSensitive: poi.kind === 'outdoor' || poi.kind === 'viewpoint',
        provenance: { ...osmProv },
      };
      events.push(visit);
      charges.push({
        id: `ch-${visit.id}`,
        title: `Entry: ${tidyName(poi.name)}`,
        category: 'activity',
        amount: null,
        basis: 'per_person',
        beneficiaries: everyone,
        eventId: visit.id,
        paidAt: 'event',
        status: 'estimate',
        provenance: unknownPrice,
      });
      after = visit.id;
      here = place;
      if (i + 1 === lunchAfter) {
        const spot = [...food].sort(
          (a, b) => haversineKm(here.lngLat, a.lngLat) - haversineKm(here.lngLat, b.lngLat),
        )[0];
        const lunchPlace = spot && haversineKm(here.lngLat, spot.lngLat) < 3 ? placeOf(spot) : here;
        if (lunchPlace !== here) {
          const t2 = move(day.id, here, lunchPlace, after, everyone);
          events.push(t2);
          after = t2.id;
          here = lunchPlace;
        }
        const lunch: PlanEvent = {
          id: `${day.id}-lunch`,
          dayId: day.id,
          kind: 'meal',
          title:
            lunchPlace === stay || lunchPlace.kind === 'food' || lunchPlace.kind === 'cafe'
              ? `Lunch at ${lunchPlace.name}`
              : `Lunch near ${lunchPlace.name}`,
          placeId: lunchPlace.id,
          attendees: everyone,
          after: [after],
          durationMin: 60,
          experience: true,
          provenance: est('Meal break'),
        };
        events.push(lunch);
        charges.push({
          id: `ch-${lunch.id}`,
          title: `Lunch, ${day.label}`,
          category: 'food',
          amount: null,
          basis: 'per_person',
          beneficiaries: everyone,
          eventId: lunch.id,
          paidAt: 'event',
          status: 'estimate',
          provenance: unknownPrice,
        });
        after = lunch.id;
        if (restMin) {
          const rest: PlanEvent = {
            id: `${day.id}-rest`,
            dayId: day.id,
            kind: 'rest',
            title: 'Slow afternoon break',
            placeId: here.id,
            attendees: everyone,
            after: [after],
            durationMin: restMin,
            provenance: est(
              restMin > R.restAfterLunchMin
                ? 'Rest time from a traveler profile (daily free time)'
                : 'Rest time chosen by the relaxed style',
            ),
          };
          events.push(rest);
          after = rest.id;
        }
      }
    }
    // Back to the stay for the night (unless the trip ends with departures from here).
    if (here !== stay && (!isLast || !req.travelers.some((t) => t.back))) {
      const home = move(day.id, here, stay, after, everyone);
      events.push(home);
      after = home.id;
    }
    if (isLast)
      for (const t of req.travelers) {
        if (!t.back) continue;
        const j = journey(t, t.back, 'depart');
        events.push({ ...j.event, after: after ? [after] : [], bufferBeforeMin: 30 });
        addJourneyCharge(j.event.id, j.event.title, t.id, j.cost);
      }
  }

  charges.push({
    id: 'stay-main',
    title: `Stay: ${stay.name}`,
    category: 'stay',
    amount: null,
    basis: 'shared_equal',
    beneficiaries: everyone,
    paidAt: 'before_trip',
    status: 'estimate',
    provenance: unknownPrice,
  });

  // A day that begins with a fixed early journey starts in time to reach it.
  const startOf = (dayId: string, dflt: string) => {
    const fixed = events
      .filter((e) => e.dayId === dayId && e.fixedStart && e.after.length === 0)
      .map((e) => e.fixedStart!)
      .sort()[0];
    if (!fixed || fixed >= dflt) return dflt;
    const m = Math.max(0, Number(fixed.slice(0, 2)) * 60 + Number(fixed.slice(3, 5)) - 30);
    return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  };
  const daysOut = days.map((d) => ({ ...d, startTime: startOf(d.id, d.startTime) }));

  const plan: PlanDocument = {
    schemaVersion: 1,
    id: `gen-${cat.id}-${req.style}`,
    title: req.title ?? `${cat.name}: ${STYLE_LABEL[req.style].toLowerCase()} ${req.days}-day plan`,
    currency: req.currency,
    zone: Z,
    sample: false,
    travelers,
    places,
    days: daysOut,
    events,
    charges,
    levers: events
      .filter((e) => e.optional)
      .map((e) => ({
        id: `skip-${e.id}`,
        kind: 'event.skip' as const,
        eventId: e.id,
        label: `Skip ${e.title}`,
      })),
    routes: [],
  };
  const evaluation = evaluate(plan, { budgets: {} });
  const mine = evaluation.events.filter((e) => e.status !== 'cancelled' && e.status !== 'skipped');
  return {
    style: req.style,
    label: STYLE_LABEL[req.style],
    plan,
    evaluation,
    placeIds: [...used],
    metrics: {
      stops: mine.filter((e) => e.kind === 'activity').length,
      experienceMin: mine.filter((e) => e.experience).reduce((a, e) => a + e.durationMin, 0),
      walkMin: mine.filter((e) => e.mode === 'walk').reduce((a, e) => a + e.durationMin, 0),
      transfers: mine.filter((e) => e.kind === 'transit').length,
      hardIssues: evaluation.issues.filter((i) => i.severity === 'hard').length,
      unknownPrices: charges.filter((c) => c.amount === null).length,
      hoursUnknown: places.filter((p) => p.hours === null).length,
    },
  };
}

/**
 * Generate one alternative and validate it with the engine. If a day overruns a fixed journey or
 * a closing time, that day loses its last stop and the plan is rebuilt (bounded attempts), so the
 * traveler is only offered plans the engine accepts, or told plainly what still conflicts.
 */
export function generateItinerary(req: GenerateRequest): GeneratedItinerary {
  const cuts: Record<string, number> = {};
  const banned = new Set<string>();
  let g = buildItinerary(req, cuts, banned);
  for (let attempt = 0; attempt < 8 && g.metrics.hardIssues > 0; attempt++) {
    const byId = new Map(g.plan.events.map((e) => [e.id, e]));
    for (const i of g.evaluation.issues.filter((x) => x.severity === 'hard'))
      for (const id of i.eventIds) {
        const e = byId.get(id);
        if (!e) continue;
        // A place that is closed, past last entry or closing too soon for a visit is swapped for
        // another (lunch spots included); an otherwise overrun day loses its last stop.
        if (
          i.ruleId === 'R-PLACE-CLOSED' ||
          i.ruleId === 'R-TIME-LAST-ENTRY' ||
          i.ruleId === 'R-TIME-CLOSING'
        ) {
          if (e.placeId) banned.add(e.placeId);
        } else cuts[e.dayId] = (cuts[e.dayId] ?? 0) + 1;
      }
    g = buildItinerary(req, cuts, banned);
  }
  return g;
}

/**
 * Up to four distinct alternatives. Later styles are nudged away from places the earlier ones
 * used, so the options differ in substance, not just labels. Infeasible plans are dropped.
 */
export function generateAlternatives(
  req: Omit<GenerateRequest, 'style' | 'avoid'>,
  styles: readonly ItineraryStyle[] = ['balanced', 'relaxed', 'packed', 'budget'],
): GeneratedItinerary[] {
  const out: GeneratedItinerary[] = [];
  const seen = new Set<string>();
  for (const style of styles) {
    const g = generateItinerary({ ...req, style, avoid: seen });
    for (const id of g.placeIds) seen.add(id);
    out.push(g);
  }
  return out;
}

/** One-line, factual differences between an alternative and the balanced one. */
export function explainAlternative(a: GeneratedItinerary, base: GeneratedItinerary): string[] {
  const r: string[] = [];
  const d = (x: number, y: number) => x - y;
  const stops = d(a.metrics.stops, base.metrics.stops);
  if (stops) r.push(`${Math.abs(stops)} ${stops > 0 ? 'more' : 'fewer'} stops`);
  const exp = Math.round(d(a.metrics.experienceMin, base.metrics.experienceMin) / 60);
  if (exp) r.push(`${Math.abs(exp)} h ${exp > 0 ? 'more' : 'less'} time at places`);
  const walk = d(a.metrics.walkMin, base.metrics.walkMin);
  if (Math.abs(walk) >= 10) r.push(`${Math.abs(walk)} min ${walk > 0 ? 'more' : 'less'} walking`);
  const shared = a.placeIds.filter((id) => base.placeIds.includes(id)).length;
  r.push(`${a.placeIds.length - shared} places not in the balanced plan`);
  if (a.metrics.hardIssues) r.push(`${a.metrics.hardIssues} conflict(s) to resolve`);
  return r;
}
