import type { Mode } from './plan';
import type { Provenance } from './provenance';
import { MINUTE, toLocal } from './time';

/** F05 multi-origin meeting optimisation over explicit, sourced journey options. */
export interface JourneyLeg {
  readonly mode: Mode;
  readonly fromName: string;
  readonly toName: string;
  readonly depart: number;
  readonly arrive: number;
  readonly costMinor: number | null;
  readonly provenance: Provenance;
}

export interface JourneyOption {
  readonly id: string;
  readonly travelerId: string;
  readonly direction: 'out' | 'back';
  readonly legs: readonly JourneyLeg[];
}

export interface DestinationCandidate {
  readonly id: string;
  readonly name: string;
  readonly region: string;
  readonly lngLat: readonly [number, number];
  readonly zone: string;
  readonly tags: readonly string[];
  /** Per-person stay + local costs for the whole stay, excluding transport. */
  readonly localCostPerPersonMinor: number | null;
  readonly weatherConfidence: 'good' | 'mixed' | 'poor' | 'unknown';
  readonly options: readonly JourneyOption[];
  readonly provenance: Provenance;
  /** Minutes of required shared local transfer at the destination (counted once). */
  readonly localTransferMin?: number;
}

export interface GroupTraveler {
  readonly id: string;
  readonly name: string;
  readonly earliestDepart: number;
  readonly returnDeadline: number;
  readonly avoidOvernight?: readonly Mode[];
}

export type Objective =
  | 'lowest_group_cost'
  | 'lowest_max_personal'
  | 'most_shared_time'
  | 'least_fatigue'
  | 'fewest_transfers'
  | 'preference_match';

export const OBJECTIVES: readonly Objective[] = [
  'most_shared_time',
  'lowest_group_cost',
  'lowest_max_personal',
  'least_fatigue',
  'fewest_transfers',
  'preference_match',
];

export interface TravelerPlanChoice {
  readonly travelerId: string;
  readonly outId: string;
  readonly backId: string;
  readonly arrive: number;
  readonly leave: number;
  readonly transportCostMinor: number | null;
  readonly personalCostMinor: number | null;
  readonly transitMin: number;
  readonly transfers: number;
  readonly overnightLegs: number;
  readonly earlyStarts: number;
}

export interface Blocker {
  readonly travelerId: string;
  readonly reason: string;
  readonly code: 'no_outbound' | 'no_return' | 'deadline' | 'overnight' | 'no_overlap' | 'no_route';
}

export interface RankedDestination {
  readonly candidateId: string;
  readonly name: string;
  readonly feasible: boolean;
  readonly blockers: readonly Blocker[];
  readonly choices: readonly TravelerPlanChoice[];
  /** With unknown fares or stay costs this is a lower bound (see costKnown). */
  readonly groupCostMinor: number | null;
  readonly maxPersonalMinor: number | null;
  /** False when any fare or the stay cost is unknown: totals are lower bounds. */
  readonly costKnown: boolean;
  readonly sharedMin: number;
  readonly arrivalSpreadMin: number;
  readonly fatigue: number;
  readonly transfers: number;
  readonly preferenceMatch: number;
  readonly unknowns: readonly string[];
  readonly reasons: readonly string[];
  readonly rank: number | null;
  /** Visible only to the matching traveler (affordability against their private ceiling). */
  readonly affordability?: Readonly<Record<string, 'within' | 'over' | 'unknown'>>;
  readonly fitsAllBudgets: boolean | null;
}

function legsOvernight(leg: JourneyLeg, zone: string): boolean {
  const s = toLocal(leg.depart, zone);
  const e = toLocal(leg.arrive, zone);
  const sh = Number(s.time.slice(0, 2));
  const eh = Number(e.time.slice(0, 2));
  return s.date !== e.date || sh >= 23 || sh < 5 || (eh > 0 && eh < 5);
}

function optionSummary(o: JourneyOption, zone: string) {
  const first = o.legs[0]!;
  const last = o.legs[o.legs.length - 1]!;
  const cost = o.legs.every((l) => l.costMinor !== null)
    ? o.legs.reduce((a, l) => a + (l.costMinor ?? 0), 0)
    : null;
  return {
    depart: first.depart,
    arrive: last.arrive,
    cost,
    transitMin: Math.round((last.arrive - first.depart) / MINUTE),
    transfers: o.legs.length - 1,
    overnightModes: o.legs.filter((l) => legsOvernight(l, zone)).map((l) => l.mode),
    earlyStart: Number(toLocal(first.depart, zone).time.slice(0, 2)) < 6 ? 1 : 0,
  };
}

function scoreOf(r: RankedDestination, objective: Objective): number[] {
  // A lower bound is not a price: options with unknown costs never win a cost comparison.
  const unknown = r.costKnown ? 0 : 1;
  const cost = r.costKnown
    ? (r.groupCostMinor ?? Number.MAX_SAFE_INTEGER)
    : Number.MAX_SAFE_INTEGER;
  const maxP = r.costKnown
    ? (r.maxPersonalMinor ?? Number.MAX_SAFE_INTEGER)
    : Number.MAX_SAFE_INTEGER;
  switch (objective) {
    case 'lowest_group_cost':
      return [unknown, r.groupCostMinor ?? Number.MAX_SAFE_INTEGER, -r.sharedMin];
    case 'lowest_max_personal':
      return [unknown, r.maxPersonalMinor ?? Number.MAX_SAFE_INTEGER, cost];
    case 'most_shared_time':
      return [-r.sharedMin, cost];
    case 'least_fatigue':
      return [r.fatigue, -r.sharedMin];
    case 'fewest_transfers':
      return [r.transfers, r.fatigue];
    case 'preference_match':
      return [-r.preferenceMatch, -r.sharedMin];
  }
}

export interface RankRequest {
  readonly travelers: readonly GroupTraveler[];
  readonly interests: readonly string[];
  readonly objective: Objective;
  readonly zone: string;
  /** Private budgets: only used inside authorised computation; never echoed to other travelers. */
  readonly budgets?: Readonly<Record<string, number>>;
  /** What the budgets cover. 'local_only' compares them with stay, food and activities, excluding travel. */
  readonly budgetCovers?: 'door_to_door' | 'local_only';
}

export function rankDestinations(
  req: RankRequest,
  candidates: readonly DestinationCandidate[],
): RankedDestination[] {
  const evaluated = [...candidates]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((c) => evaluateCandidate(req, c));
  const feasible = evaluated.filter((r) => r.feasible);
  feasible.sort((a, b) => {
    const sa = scoreOf(a, req.objective);
    const sb = scoreOf(b, req.objective);
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sa[i]! - sb[i]!;
    return a.candidateId.localeCompare(b.candidateId);
  });
  const ranked = feasible.map((r, i) => ({ ...r, rank: i + 1 }));
  addComparativeReasons(ranked, req.objective);
  return [...ranked, ...evaluated.filter((r) => !r.feasible)];
}

function evaluateCandidate(req: RankRequest, c: DestinationCandidate): RankedDestination {
  const blockers: Blocker[] = [];
  const unknowns: string[] = [];
  const perTraveler: TravelerPlanChoice[][] = [];
  for (const t of req.travelers) {
    const outs = c.options.filter((o) => o.travelerId === t.id && o.direction === 'out');
    const backs = c.options.filter((o) => o.travelerId === t.id && o.direction === 'back');
    if (outs.length === 0) {
      blockers.push({
        travelerId: t.id,
        code: 'no_route',
        reason: `No known way for ${t.name} to reach ${c.name}`,
      });
      perTraveler.push([]);
      continue;
    }
    if (backs.length === 0) {
      blockers.push({
        travelerId: t.id,
        code: 'no_route',
        reason: `No known return for ${t.name} from ${c.name}`,
      });
      perTraveler.push([]);
      continue;
    }
    const choices: TravelerPlanChoice[] = [];
    let overnightBlocked = 0;
    let deadlineBlocked = 0;
    let departBlocked = 0;
    for (const o of outs) {
      const so = optionSummary(o, req.zone);
      if (so.depart < t.earliestDepart) {
        departBlocked++;
        continue;
      }
      if (so.overnightModes.some((m) => t.avoidOvernight?.includes(m))) {
        overnightBlocked++;
        continue;
      }
      for (const b of backs) {
        const sb = optionSummary(b, req.zone);
        if (sb.depart <= so.arrive) continue;
        if (sb.arrive > t.returnDeadline) {
          deadlineBlocked++;
          continue;
        }
        if (sb.overnightModes.some((m) => t.avoidOvernight?.includes(m))) {
          overnightBlocked++;
          continue;
        }
        const transport = so.cost !== null && sb.cost !== null ? so.cost + sb.cost : null;
        const personal =
          transport !== null && c.localCostPerPersonMinor !== null
            ? transport + c.localCostPerPersonMinor
            : null;
        choices.push({
          travelerId: t.id,
          outId: o.id,
          backId: b.id,
          arrive: so.arrive,
          leave: sb.depart,
          transportCostMinor: transport,
          personalCostMinor: personal,
          transitMin: so.transitMin + sb.transitMin,
          transfers: so.transfers + sb.transfers,
          overnightLegs: so.overnightModes.length + sb.overnightModes.length,
          earlyStarts: so.earlyStart + sb.earlyStart,
        });
      }
    }
    if (choices.length === 0) {
      if (overnightBlocked > 0 && deadlineBlocked === 0)
        blockers.push({
          travelerId: t.id,
          code: 'overnight',
          reason: `${t.name} would need overnight travel they asked to avoid`,
        });
      else if (deadlineBlocked > 0)
        blockers.push({
          travelerId: t.id,
          code: 'deadline',
          reason: `${t.name} cannot get back before their deadline`,
        });
      else if (departBlocked > 0)
        blockers.push({
          travelerId: t.id,
          code: 'no_outbound',
          reason: `Every way there leaves before ${t.name} is free`,
        });
      else
        blockers.push({
          travelerId: t.id,
          code: 'no_return',
          reason: `No return option leaves after ${t.name} arrives`,
        });
    }
    perTraveler.push(choices);
  }
  const base = {
    candidateId: c.id,
    name: c.name,
    preferenceMatch: req.interests.filter((i) => c.tags.includes(i)).length,
  };
  if (blockers.length > 0) {
    return {
      ...base,
      feasible: false,
      blockers,
      choices: [],
      groupCostMinor: null,
      maxPersonalMinor: null,
      costKnown: false,
      sharedMin: 0,
      arrivalSpreadMin: 0,
      fatigue: 0,
      transfers: 0,
      unknowns,
      reasons: blockers.map((b) => b.reason),
      rank: null,
      fitsAllBudgets: null,
    };
  }
  // Joint choice: maximise shared time first, then lower cost and fatigue; bounded enumeration.
  const best = chooseJointly(perTraveler, req.objective, c.localTransferMin ?? 0);
  if (!best) {
    return {
      ...base,
      feasible: false,
      blockers: [
        { travelerId: '', code: 'no_overlap', reason: 'Arrivals and departures never overlap' },
      ],
      choices: [],
      groupCostMinor: null,
      maxPersonalMinor: null,
      costKnown: false,
      sharedMin: 0,
      arrivalSpreadMin: 0,
      fatigue: 0,
      transfers: 0,
      unknowns,
      reasons: ['The group is never at the destination together'],
      rank: null,
      fitsAllBudgets: null,
    };
  }
  const costs = best.choices.map((x) => x.personalCostMinor);
  const known = costs.every((x) => x !== null);
  if (!known) unknowns.push('One or more fares are unknown; totals show a lower bound');
  if (c.localCostPerPersonMinor === null) unknowns.push('Local stay costs unknown');
  if (c.weatherConfidence === 'unknown') unknowns.push('No usable forecast for these dates');
  const affordability: Record<string, 'within' | 'over' | 'unknown'> = {};
  if (req.budgets) {
    for (const ch of best.choices) {
      const ceiling = req.budgets[ch.travelerId];
      if (ceiling === undefined) continue;
      const spend =
        req.budgetCovers === 'local_only' ? c.localCostPerPersonMinor : ch.personalCostMinor;
      affordability[ch.travelerId] =
        spend === null ? 'unknown' : spend <= ceiling ? 'within' : 'over';
    }
  }
  const values = Object.values(affordability);
  const fitsAllBudgets =
    values.length === 0
      ? null
      : values.includes('over')
        ? false
        : values.includes('unknown')
          ? null
          : true;
  const groupCost = costs.reduce<number>((a, x) => a + (x ?? 0), 0);
  const reasons: string[] = [];
  reasons.push(`${Math.round(best.sharedMin / 60)} h together after everyone arrives`);
  if (base.preferenceMatch > 0)
    reasons.push(
      `Matches ${base.preferenceMatch} of ${req.interests.length} interests (${req.interests.filter((i) => c.tags.includes(i)).join(', ')})`,
    );
  if (best.spread > 0)
    reasons.push(`Arrivals spread over ${Math.round((best.spread / 60) * 10) / 10} h`);
  return {
    ...base,
    feasible: true,
    blockers: [],
    choices: best.choices,
    groupCostMinor: groupCost,
    maxPersonalMinor: Math.max(...costs.map((x) => x ?? 0)),
    costKnown: known && c.localCostPerPersonMinor !== null,
    sharedMin: best.sharedMin,
    arrivalSpreadMin: best.spread,
    fatigue: best.fatigue,
    transfers: best.transfers,
    unknowns,
    reasons,
    rank: null,
    affordability,
    fitsAllBudgets,
  };
}

function chooseJointly(
  perTraveler: TravelerPlanChoice[][],
  objective: Objective,
  localTransferMin: number,
) {
  const limit = 50_000;
  // Keep each traveler's Pareto-useful options to bound the product.
  const pruned = perTraveler.map((opts) =>
    opts.filter(
      (a) =>
        !opts.some(
          (b) =>
            b !== a &&
            b.arrive <= a.arrive &&
            b.leave >= a.leave &&
            (b.personalCostMinor ?? Infinity) <= (a.personalCostMinor ?? Infinity) &&
            b.transitMin <= a.transitMin &&
            (b.arrive < a.arrive ||
              b.leave > a.leave ||
              (b.personalCostMinor ?? Infinity) < (a.personalCostMinor ?? Infinity) ||
              b.transitMin < a.transitMin),
        ),
    ),
  );
  let product = 1;
  for (const p of pruned) product *= Math.max(1, p.length);
  let best: {
    choices: TravelerPlanChoice[];
    sharedMin: number;
    spread: number;
    fatigue: number;
    transfers: number;
    cost: number;
    key: string;
  } | null = null;
  const consider = (choices: TravelerPlanChoice[]) => {
    const start = Math.max(...choices.map((c) => c.arrive));
    const end = Math.min(...choices.map((c) => c.leave));
    const sharedMin = Math.max(0, Math.round((end - start) / MINUTE) - localTransferMin);
    if (end <= start) return;
    const spread = Math.round((start - Math.min(...choices.map((c) => c.arrive))) / MINUTE);
    const fatigue = choices.reduce(
      (a, c) => a + c.transitMin / 60 + c.overnightLegs * 4 + c.earlyStarts * 2 + c.transfers,
      0,
    );
    const transfers = choices.reduce((a, c) => a + c.transfers, 0);
    const cost = choices.reduce((a, c) => a + (c.personalCostMinor ?? 0), 0);
    const key = choices.map((c) => c.outId + c.backId).join('|');
    const cand = {
      choices,
      sharedMin,
      spread,
      fatigue: Math.round(fatigue * 10) / 10,
      transfers,
      cost,
      key,
    };
    if (!best) {
      best = cand;
      return;
    }
    const vec = (x: typeof cand) =>
      objective === 'lowest_group_cost' || objective === 'lowest_max_personal'
        ? [x.cost, -x.sharedMin, x.fatigue]
        : objective === 'least_fatigue' || objective === 'fewest_transfers'
          ? [x.fatigue, -x.sharedMin, x.cost]
          : [-x.sharedMin, x.cost, x.fatigue];
    const a = vec(cand);
    const b = vec(best);
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        if (a[i]! < b[i]!) best = cand;
        return;
      }
    }
    if (cand.key < best.key) best = cand;
  };
  if (product <= limit) {
    const walk = (i: number, acc: TravelerPlanChoice[]) => {
      if (i === pruned.length) return consider(acc);
      for (const o of pruned[i]!) walk(i + 1, [...acc, o]);
    };
    walk(0, []);
  } else {
    consider(
      pruned.map((p) => [...p].sort((a, b) => b.leave - b.arrive - (a.leave - a.arrive))[0]!),
    );
  }
  return best as {
    choices: TravelerPlanChoice[];
    sharedMin: number;
    spread: number;
    fatigue: number;
    transfers: number;
    cost: number;
  } | null;
}

function addComparativeReasons(ranked: RankedDestination[], objective: Objective): void {
  const cheapest = [...ranked].sort(
    (a, b) => (a.groupCostMinor ?? Infinity) - (b.groupCostMinor ?? Infinity),
  )[0];
  const longest = [...ranked].sort((a, b) => b.sharedMin - a.sharedMin)[0];
  if (!cheapest || !longest || cheapest === longest) return;
  const diffH = Math.round((longest.sharedMin - cheapest.sharedMin) / 60);
  const diffCost = Math.round(
    ((longest.groupCostMinor ?? 0) - (cheapest.groupCostMinor ?? 0)) / 100,
  );
  const lastArrive = (r: RankedDestination) => Math.max(...r.choices.map((c) => c.arrive));
  const firstLeave = (r: RankedDestination) => Math.min(...r.choices.map((c) => c.leave));
  const why: string[] = [];
  const lateBy = Math.round((lastArrive(cheapest) - lastArrive(longest)) / 3_600_000);
  const earlyBy = Math.round((firstLeave(longest) - firstLeave(cheapest)) / 3_600_000);
  if (lateBy > 0) why.push(`the last traveler arrives ${lateBy} h later`);
  if (earlyBy > 0) why.push(`the first traveler must leave ${earlyBy} h earlier`);
  (cheapest.reasons as string[]).push(
    `Cheapest option, but ${diffH} h less time together than ${longest.name}${why.length ? ` because ${why.join(' and ')}` : ''}`,
  );
  (longest.reasons as string[]).push(
    `Costs ₹${diffCost.toLocaleString('en-IN')} more for the group than ${cheapest.name} and gives ${diffH} h more together`,
  );
  void objective;
}
