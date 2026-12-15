import {
  allLevers,
  evaluate,
  leverTargets,
  type EngineResult,
  type EvaluateOptions,
  type Issue,
} from './engine';
import type { Lever, Perturbation, PlanDocument, PrivateInputs } from './plan';

/**
 * Repair search (F03). Objective, in priority order:
 *   1. fewest changes
 *   2. fewest lost experience minutes
 *   3. lowest added spend across remaining travelers
 *   4. stable tie-breaker: lever IDs in document order, joined
 * Hard return windows, fixed bookings and locks are never relaxed by the search.
 */
export const REPAIR_POLICY_VERSION = 'repair-1.0.0';

export interface RepairCandidate {
  readonly leverIds: readonly string[];
  readonly levers: readonly Lever[];
  readonly result: EngineResult;
  readonly changes: number;
  readonly lostExperienceMin: number;
  readonly addedCostMinor: number;
  readonly hardCount: number;
  readonly violationScore: number;
  readonly key: string;
}

export interface Relaxation {
  readonly kind: 'start_earlier' | 'unlock' | 'reduce_buffer' | 'increase_budget' | 'remove_stop';
  readonly message: string;
  readonly minutes?: number;
  readonly amountMinor?: number;
  readonly ids?: readonly string[];
  readonly private?: boolean;
}

export type RepairStatus =
  'not_needed' | 'repaired' | 'infeasible' | 'insufficient_data' | 'timed_out';

export interface RepairOutcome {
  readonly status: RepairStatus;
  readonly policyVersion: string;
  readonly disrupted: EngineResult;
  readonly best?: RepairCandidate;
  readonly alternative?: RepairCandidate;
  /** Closest candidate when infeasible (fewest/smallest remaining hard violations). */
  readonly closest?: RepairCandidate;
  readonly relaxations: readonly Relaxation[];
  readonly evaluated: number;
  readonly eligibleLevers: readonly Lever[];
  readonly excludedByLock: readonly Lever[];
  readonly exhaustive: boolean;
  /** Set when the best candidate came from the optional external solver (after revalidation). */
  readonly solver?: 'ortools-cp-sat';
}

export interface RepairRequest {
  readonly scenario: readonly Perturbation[];
  readonly locks?: readonly string[];
  readonly maxExhaustiveLevers?: number;
  readonly deadlineMs?: number;
  readonly now?: () => number;
}

function conflicts(levers: readonly Lever[]): boolean {
  const skipped = new Set<string>();
  const swapped = new Set<string>();
  const shortened = new Set<string>();
  for (const l of levers) {
    if (l.kind === 'event.skip') {
      if (skipped.has(l.eventId) || shortened.has(l.eventId)) return true;
      skipped.add(l.eventId);
    } else if (l.kind === 'event.shorten') {
      if (skipped.has(l.eventId) || shortened.has(l.eventId)) return true;
      shortened.add(l.eventId);
    } else {
      if (swapped.has(l.chargeId)) return true;
      swapped.add(l.chargeId);
    }
  }
  return false;
}

function lostMinutes(
  plan: PlanDocument,
  disrupted: EngineResult,
  levers: readonly Lever[],
): number {
  let lost = 0;
  for (const l of levers) {
    if (l.kind === 'event.skip') {
      const ev = disrupted.events.find((e) => e.id === l.eventId);
      if (ev && ev.experience && ev.status !== 'skipped' && ev.status !== 'cancelled')
        lost += ev.durationMin;
    } else if (l.kind === 'event.shorten') {
      const ev = plan.events.find((e) => e.id === l.eventId);
      if (ev && (ev.experience ?? (ev.kind === 'activity' || ev.kind === 'meal')))
        lost += l.minutes;
    }
  }
  return lost;
}

/** Sum of hard-violation magnitudes: minutes late plus whole currency units over budget. Used only to rank infeasible candidates. */
export function violationScore(r: EngineResult): number {
  let s = 0;
  for (const i of r.issues) {
    if (i.severity !== 'hard') continue;
    if (i.ruleId === 'R-CONN-MISSED') s += Number(i.detail?.targetMissedByMin ?? 60);
    else if (i.ruleId === 'R-CONN-BUFFER') s += Number(i.detail?.shortByMin ?? 1);
    else if (i.ruleId === 'R-BUDGET-CEILING')
      s += Math.ceil(((i.available ?? 0) - (i.required ?? 0)) / 100);
    else s += 1000;
  }
  return s;
}

function compareCandidates(a: RepairCandidate, b: RepairCandidate): number {
  return (
    a.changes - b.changes ||
    a.lostExperienceMin - b.lostExperienceMin ||
    a.addedCostMinor - b.addedCostMinor ||
    a.key.localeCompare(b.key)
  );
}

function compareClosest(a: RepairCandidate, b: RepairCandidate): number {
  return (
    a.hardCount - b.hardCount || a.violationScore - b.violationScore || compareCandidates(a, b)
  );
}

function remainingCost(r: EngineResult): number {
  return r.participants.reduce((acc, id) => acc + (r.travelers[id]?.costMinor ?? 0), 0);
}

export function makeCandidate(
  plan: PlanDocument,
  priv: PrivateInputs,
  disrupted: EngineResult,
  levers: readonly Lever[],
  ordered: readonly Lever[],
  opts: EvaluateOptions,
): RepairCandidate {
  const leverIds = levers.map((l) => l.id);
  const result = evaluate(plan, priv, { ...opts, choices: leverIds });
  const orderIndex = new Map(ordered.map((l, i) => [l.id, i]));
  const key = [...leverIds]
    .sort((x, y) => (orderIndex.get(x) ?? 0) - (orderIndex.get(y) ?? 0))
    .map((id) => String(orderIndex.get(id) ?? 0).padStart(3, '0'))
    .join(',');
  return {
    leverIds,
    levers,
    result,
    changes: levers.length,
    lostExperienceMin: lostMinutes(plan, disrupted, levers),
    addedCostMinor: remainingCost(result) - remainingCost(disrupted),
    hardCount: result.issues.filter((i) => i.severity === 'hard').length,
    violationScore: violationScore(result),
    key,
  };
}

export function eligibleLevers(
  plan: PlanDocument,
  scenario: readonly Perturbation[],
  locks: readonly string[],
): { eligible: Lever[]; excluded: Lever[] } {
  const lockSet = new Set(locks);
  const eligible: Lever[] = [];
  const excluded: Lever[] = [];
  for (const l of allLevers(plan, scenario)) {
    if (leverTargets(l).some((t) => lockSet.has(t))) excluded.push(l);
    else eligible.push(l);
  }
  return { eligible, excluded };
}

/** Enumerate every subset (2^n). Used as the correctness oracle and for small n. */
export function enumerateCandidates(
  plan: PlanDocument,
  priv: PrivateInputs,
  req: RepairRequest,
  levers: readonly Lever[],
  disrupted: EngineResult,
): RepairCandidate[] {
  const opts: EvaluateOptions = { scenario: req.scenario, locks: req.locks };
  const out: RepairCandidate[] = [];
  const n = levers.length;
  for (let mask = 0; mask < 1 << n; mask++) {
    const subset = levers.filter((_, i) => (mask >> i) & 1);
    if (conflicts(subset)) continue;
    out.push(makeCandidate(plan, priv, disrupted, subset, levers, opts));
  }
  return out;
}

/**
 * Branch-and-bound by increasing change count. Finds the same optimum as the oracle
 * because the primary objective is the number of changes: all subsets of size k are
 * evaluated before any of size k+1, and the search stops after the first size with a
 * feasible candidate.
 */
export function searchBySize(
  plan: PlanDocument,
  priv: PrivateInputs,
  req: RepairRequest,
  levers: readonly Lever[],
  disrupted: EngineResult,
): { feasible: RepairCandidate[]; all: RepairCandidate[]; timedOut: boolean } {
  const opts: EvaluateOptions = { scenario: req.scenario, locks: req.locks };
  const now = req.now ?? Date.now;
  const started = now();
  const all: RepairCandidate[] = [];
  const feasible: RepairCandidate[] = [];
  let firstFeasibleSize = Infinity;
  const n = levers.length;
  const combos = function* (k: number, startAt = 0, acc: number[] = []): Generator<number[]> {
    if (acc.length === k) {
      yield acc;
      return;
    }
    for (let i = startAt; i < n; i++) yield* combos(k, i + 1, [...acc, i]);
  };
  for (let k = 0; k <= n; k++) {
    if (k > firstFeasibleSize + 1) break; // keep one extra size for a meaningful alternative
    for (const idx of combos(k)) {
      if (req.deadlineMs !== undefined && now() - started > req.deadlineMs)
        return { feasible, all, timedOut: true };
      const subset = idx.map((i) => levers[i]!);
      if (conflicts(subset)) continue;
      const c = makeCandidate(plan, priv, disrupted, subset, levers, opts);
      all.push(c);
      if (c.result.feasible) {
        feasible.push(c);
        firstFeasibleSize = Math.min(firstFeasibleSize, k);
      }
    }
  }
  return { feasible, all, timedOut: false };
}

function pickAlternative(
  sorted: readonly RepairCandidate[],
  best: RepairCandidate,
): RepairCandidate | undefined {
  const bestSet = new Set(best.leverIds);
  return sorted.find(
    (c) =>
      c !== best &&
      !best.leverIds.every((id) => c.leverIds.includes(id)) &&
      !c.leverIds.every((id) => bestSet.has(id)),
  );
}

function timeLateness(r: EngineResult): { minutes: number; eventId: string } | null {
  for (const i of r.issues) {
    if (i.ruleId === 'R-CONN-MISSED' && i.detail)
      return { minutes: Number(i.detail.targetMissedByMin), eventId: i.eventIds[0]! };
    if (i.ruleId === 'R-CONN-BUFFER' && i.detail)
      return { minutes: Number(i.detail.shortByMin), eventId: i.eventIds[0]! };
  }
  return null;
}

export function findRepairs(
  plan: PlanDocument,
  priv: PrivateInputs,
  req: RepairRequest,
): RepairOutcome {
  const locks = req.locks ?? [];
  const disrupted = evaluate(plan, priv, { scenario: req.scenario, locks });
  const { eligible, excluded } = eligibleLevers(plan, req.scenario, locks);
  const base = {
    policyVersion: REPAIR_POLICY_VERSION,
    disrupted,
    eligibleLevers: eligible,
    excludedByLock: excluded,
  };
  if (disrupted.feasible) {
    return { ...base, status: 'not_needed', relaxations: [], evaluated: 1, exhaustive: true };
  }
  const maxExhaustive = req.maxExhaustiveLevers ?? 12;
  let candidates: RepairCandidate[];
  let feasible: RepairCandidate[];
  let timedOut = false;
  const exhaustive = eligible.length <= maxExhaustive;
  if (exhaustive) {
    candidates = enumerateCandidates(plan, priv, req, eligible, disrupted);
    feasible = candidates.filter((c) => c.result.feasible);
  } else {
    const r = searchBySize(plan, priv, req, eligible, disrupted);
    candidates = r.all;
    feasible = r.feasible;
    timedOut = r.timedOut;
  }
  const sorted = [...feasible].sort(compareCandidates);
  const best = sorted[0];
  if (best) {
    return {
      ...base,
      status: 'repaired',
      best,
      alternative: pickAlternative(sorted, best),
      relaxations: [],
      evaluated: candidates.length,
      exhaustive,
    };
  }
  const closest = [...candidates].sort(compareClosest)[0];
  const relaxations = explainInfeasible(plan, priv, req, closest, excluded);
  const onlyEvidence = disrupted.issues.every((i: Issue) => i.severity !== 'hard');
  return {
    ...base,
    status: timedOut ? 'timed_out' : onlyEvidence ? 'insufficient_data' : 'infeasible',
    closest,
    relaxations,
    evaluated: candidates.length,
    exhaustive,
  };
}

function explainInfeasible(
  plan: PlanDocument,
  priv: PrivateInputs,
  req: RepairRequest,
  closest: RepairCandidate | undefined,
  excluded: readonly Lever[],
): Relaxation[] {
  const out: Relaxation[] = [];
  if (!closest) return out;
  const late = timeLateness(closest.result);
  if (late && late.minutes > 0) {
    const delayed = req.scenario.find((p) => p.type === 'day.delay');
    const cuts = closest.levers.length ? ' with the time cuts' : '';
    out.push({
      kind: 'start_earlier',
      minutes: late.minutes,
      message: delayed
        ? `Starting ${late.minutes} minutes earlier would restore the required buffer${cuts}.`
        : `Gaining ${late.minutes} more minutes before the connection would restore the required buffer${cuts}.`,
      ids: [late.eventId],
    });
    const ev = plan.events.find((e) => e.id === late.eventId);
    if (ev?.bufferBeforeMin && late.minutes <= ev.bufferBeforeMin) {
      out.push({
        kind: 'reduce_buffer',
        minutes: late.minutes,
        message: `Accepting a ${ev.bufferBeforeMin - late.minutes}-minute buffer instead of ${ev.bufferBeforeMin} would reach “${ev.title}”. This relaxes a safety margin and needs explicit agreement.`,
        ids: [ev.id],
      });
    }
  }
  if (excluded.length) {
    const unlocked = findRepairs(plan, priv, { ...req, locks: [] });
    if (unlocked.status === 'repaired' && unlocked.best) {
      const needed = unlocked.best.levers.filter((l) => excluded.some((x) => x.id === l.id));
      if (needed.length) {
        const ids = [...new Set(needed.flatMap(leverTargets))].filter((id) =>
          (req.locks ?? []).includes(id),
        );
        out.push({
          kind: 'unlock',
          ids,
          message: `Unlocking ${needed.map((l) => l.label.replace(/^Skip /, '')).join(', ')} allows a repair: ${unlocked.best.levers.map((l) => l.label).join(', ')}.`,
        });
      }
    }
  }
  for (const i of closest.result.issues) {
    if (i.ruleId === 'R-BUDGET-CEILING' && i.travelerId) {
      out.push({
        kind: 'increase_budget',
        amountMinor: (i.available ?? 0) - (i.required ?? 0),
        message: 'Raising one private budget ceiling would allow this plan.',
        private: true,
        ids: [i.travelerId],
      });
    }
    if (i.ruleId === 'R-PLACE-CLOSED' || i.ruleId === 'R-WEATHER-BLOCKED') {
      out.push({
        kind: 'remove_stop',
        ids: i.eventIds,
        message: 'Removing the blocked stop would clear this conflict.',
      });
    }
  }
  return out;
}

/** Summarise a candidate against the disrupted state for the before/after view. */
export interface RepairExplanation {
  readonly changes: readonly string[];
  readonly perTravelerDeltaMinor: Readonly<Record<string, number>>;
  readonly arrivalShiftMin: Readonly<Record<string, number>>;
  readonly remainingIssues: readonly Issue[];
}

export function explainCandidate(disrupted: EngineResult, c: RepairCandidate): RepairExplanation {
  const perTravelerDeltaMinor: Record<string, number> = {};
  for (const id of c.result.participants) {
    perTravelerDeltaMinor[id] =
      (c.result.travelers[id]?.costMinor ?? 0) - (disrupted.travelers[id]?.costMinor ?? 0);
  }
  const arrivalShiftMin: Record<string, number> = {};
  for (const e of c.result.events) {
    const before = disrupted.events.find((x) => x.id === e.id);
    if (!before || e.status !== 'scheduled') continue;
    const d = Math.round((e.start - before.start) / 60000);
    if (d !== 0) arrivalShiftMin[e.id] = d;
  }
  return {
    changes: c.levers.map((l) => l.label),
    perTravelerDeltaMinor,
    arrivalShiftMin,
    remainingIssues: c.result.issues,
  };
}

// ───────── Optional external solver (OR-Tools CP-SAT service)

/** One lever's measured, additive effect against the disrupted plan. Traveler keys are opaque. */
export interface SolverLever {
  readonly id: string;
  readonly gain_min: number;
  readonly saves_minor: Readonly<Record<string, number>>;
  readonly lost_min: number;
  readonly added_cost_minor: number;
  readonly group?: string;
}

export interface SolverProblem {
  readonly levers: readonly SolverLever[];
  readonly need_min: number;
  readonly over_minor: Readonly<Record<string, number>>;
  readonly max_seconds?: number;
}

/**
 * Measure each eligible lever on its own and express the repair as a small 0/1 program for the
 * optimizer service: minutes needed before the binding connection, per-traveler amounts over their
 * ceiling, and each lever's gain, savings, lost experience and added spend. Traveler IDs are
 * replaced by positional keys (t0, t1, ...) so no identifiers or ceilings leave the API; only the
 * over-ceiling deltas do. The result is a proposal: callers must revalidate it with the engine.
 */
export function solverProblem(
  plan: PlanDocument,
  priv: PrivateInputs,
  req: RepairRequest,
): SolverProblem {
  const locks = req.locks ?? [];
  const opts: EvaluateOptions = { scenario: req.scenario, locks };
  const disrupted = evaluate(plan, priv, opts);
  const { eligible } = eligibleLevers(plan, req.scenario, locks);
  const key = new Map(disrupted.participants.map((id, i) => [id, `t${i}`]));
  const need = Math.max(0, timeLateness(disrupted)?.minutes ?? 0);
  const over: Record<string, number> = {};
  for (const id of disrupted.participants) {
    const ceiling = priv.budgets[id]?.amountMinor;
    const cost = disrupted.travelers[id]?.costMinor ?? 0;
    if (ceiling !== undefined && cost > ceiling) over[key.get(id)!] = cost - ceiling;
  }
  const levers = eligible.map((l): SolverLever => {
    const single = evaluate(plan, priv, { ...opts, choices: [l.id] });
    const remaining = Math.max(0, timeLateness(single)?.minutes ?? 0);
    const saves: Record<string, number> = {};
    for (const id of disrupted.participants) {
      const d = (disrupted.travelers[id]?.costMinor ?? 0) - (single.travelers[id]?.costMinor ?? 0);
      if (d !== 0) saves[key.get(id)!] = d;
    }
    return {
      id: l.id,
      gain_min: need - remaining,
      saves_minor: saves,
      lost_min: lostMinutes(plan, disrupted, [l]),
      added_cost_minor: remainingCost(single) - remainingCost(disrupted),
      group: l.kind === 'charge.swap' ? `charge:${l.chargeId}` : `event:${l.eventId}`,
    };
  });
  return { levers, need_min: need, over_minor: over };
}

/**
 * Adopt a solver proposal only if the deterministic engine confirms it is feasible and it beats
 * (or fills the gap left by) the engine's own search. Unknown or locked lever IDs are rejected.
 */
export function withSolverProposal(
  plan: PlanDocument,
  priv: PrivateInputs,
  req: RepairRequest,
  outcome: RepairOutcome,
  leverIds: readonly string[],
): { outcome: RepairOutcome; adopted: boolean; reason: string } {
  const byId = new Map(outcome.eligibleLevers.map((l) => [l.id, l]));
  if (!leverIds.length || leverIds.some((id) => !byId.has(id)))
    return { outcome, adopted: false, reason: 'proposal used unknown or locked levers' };
  const levers = leverIds.map((id) => byId.get(id)!);
  if (conflicts(levers))
    return { outcome, adopted: false, reason: 'proposal combined conflicting levers' };
  const opts: EvaluateOptions = { scenario: req.scenario, locks: req.locks };
  const c = makeCandidate(plan, priv, outcome.disrupted, levers, outcome.eligibleLevers, opts);
  if (!c.result.feasible)
    return { outcome, adopted: false, reason: 'engine rejected the proposal' };
  if (outcome.best && compareCandidates(c, outcome.best) >= 0)
    return {
      outcome,
      adopted: false,
      reason: 'engine search already found an equal or better repair',
    };
  return {
    outcome: {
      ...outcome,
      status: 'repaired',
      best: c,
      alternative: outcome.best ?? outcome.alternative,
      closest: undefined,
      relaxations: [],
      evaluated: outcome.evaluated + 1,
      solver: 'ortools-cp-sat',
    },
    adopted: true,
    reason: 'feasible and better',
  };
}
