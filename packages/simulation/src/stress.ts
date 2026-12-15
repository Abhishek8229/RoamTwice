import {
  evaluate,
  findRepairs,
  hash53,
  type EngineResult,
  type Perturbation,
  type PlanDocument,
  type PrivateInputs,
} from '@roamtwice/domain';

/**
 * Statistical stress testing (F09). Versioned, explicit uncertainty model. Results are
 * outcomes of hypothetical scenarios, not calibrated probabilities.
 */
// Pure package: no DOM/Node typings. Both runtimes provide setTimeout.
declare const setTimeout: (cb: () => void, ms: number) => unknown;
const yieldToEventLoop = () => new Promise<void>((r) => setTimeout(r, 0));

export const STRESS_MODEL_VERSION = 'stress-1.0.0';

export type Distribution =
  | { readonly type: 'fixed'; readonly value: number }
  | { readonly type: 'uniform'; readonly min: number; readonly max: number }
  | {
      readonly type: 'triangular';
      readonly min: number;
      readonly mode: number;
      readonly max: number;
    };

export type Shock =
  | {
      readonly id: string;
      readonly kind: 'day_delay';
      readonly dayId: string;
      readonly probability: number;
      readonly minutes: Distribution;
      readonly source: string;
    }
  | {
      readonly id: string;
      readonly kind: 'event_delay';
      readonly eventId: string;
      readonly probability: number;
      readonly minutes: Distribution;
      readonly source: string;
    }
  | {
      readonly id: string;
      readonly kind: 'closure';
      readonly eventId: string;
      readonly probability: number;
      readonly source: string;
    }
  | {
      readonly id: string;
      readonly kind: 'cost_increase';
      readonly chargeId: string;
      readonly probability: number;
      readonly pct: Distribution;
      readonly source: string;
    }
  /** One shared rain event per day affects every sensitive stop and road leg that day (not independent per leg). */
  | {
      readonly id: string;
      readonly kind: 'rain';
      readonly dayId: string;
      readonly probability: number;
      readonly source: string;
    }
  | {
      readonly id: string;
      readonly kind: 'late_participant';
      readonly participantId: string;
      readonly dayId: string;
      readonly probability: number;
      readonly minutes: Distribution;
      readonly source: string;
    };

export interface StressConfig {
  readonly seed: number;
  readonly runs: number;
  readonly shocks: readonly Shock[];
  readonly repair: boolean;
  readonly baseScenario?: readonly Perturbation[];
  readonly locks?: readonly string[];
}

export interface RunOutcome {
  readonly index: number;
  readonly perturbations: readonly Perturbation[];
  readonly withinBudget: boolean | null;
  readonly returnWithBuffer: boolean | null;
  readonly completedStops: boolean;
  readonly allConstraints: boolean;
  readonly extraCostMinor: number;
  readonly causes: readonly string[];
  readonly fragileDays: readonly string[];
  readonly repaired: boolean;
  /** Shock IDs that fired in this run (for sensitivity). */
  readonly fired?: readonly string[];
}

export interface StressSummary {
  readonly modelVersion: string;
  readonly engineVersion: string;
  readonly seed: number;
  readonly requested: number;
  readonly completed: number;
  readonly cancelled: boolean;
  readonly counts: {
    readonly withinBudget: { readonly yes: number; readonly no: number; readonly unknown: number };
    readonly returnWithBuffer: {
      readonly yes: number;
      readonly no: number;
      readonly unknown: number;
    };
    readonly completedStops: number;
    readonly allConstraints: number;
    readonly repaired: number;
  };
  readonly extraCost: {
    readonly meanMinor: number;
    readonly p50: number;
    readonly p90: number;
    readonly p95: number;
    readonly max: number;
  };
  readonly histogram: readonly {
    readonly fromMinor: number;
    readonly toMinor: number;
    readonly count: number;
  }[];
  readonly causes: readonly { readonly ruleId: string; readonly count: number }[];
  readonly fragileDay: { readonly dayId: string; readonly failures: number } | null;
  readonly exampleFailure: number | null;
  readonly shocksFired: Readonly<Record<string, number>>;
  /**
   * Sensitivity to each assumption: how often runs broke a hard constraint when the shock fired
   * versus when it did not. Conditional counts from the same runs, not a causal estimate.
   */
  readonly sensitivity: readonly {
    readonly shockId: string;
    readonly fired: number;
    readonly failedWhenFired: number;
    readonly notFired: number;
    readonly failedWhenNotFired: number;
  }[];
  readonly assumptions: readonly string[];
}

/** mulberry32 — small, fast, deterministic PRNG. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Stable substream keyed by (seed, run, shock id). Two branches see the same shock values
 * for the same run even if their event lists differ — the basis of paired comparison.
 */
export function substream(seed: number, run: number, key: string): () => number {
  const h = parseInt(hash53(`${seed}|${run}|${key}`).slice(0, 8), 36) >>> 0;
  return mulberry32(h);
}

export function sample(d: Distribution, rnd: () => number): number {
  switch (d.type) {
    case 'fixed':
      return d.value;
    case 'uniform':
      return d.min + (d.max - d.min) * rnd();
    case 'triangular': {
      const u = rnd();
      const c = (d.mode - d.min) / Math.max(1e-9, d.max - d.min);
      return u < c
        ? d.min + Math.sqrt(u * (d.max - d.min) * (d.mode - d.min))
        : d.max - Math.sqrt((1 - u) * (d.max - d.min) * (d.max - d.mode));
    }
  }
}

export function drawPerturbations(
  plan: PlanDocument,
  cfg: Pick<StressConfig, 'seed' | 'shocks'>,
  run: number,
): { perturbations: Perturbation[]; fired: string[] } {
  const out: Perturbation[] = [];
  const fired: string[] = [];
  const eventIds = new Set(plan.events.map((e) => e.id));
  const chargeIds = new Set(plan.charges.map((c) => c.id));
  const dayIds = new Set(plan.days.map((d) => d.id));
  const minutes = (x: number) => Math.max(0, Math.round(x / 5) * 5); // non-negative, 5-minute resolution
  for (const s of cfg.shocks) {
    const before = out.length;
    const rnd = substream(cfg.seed, run, s.id);
    const hit = rnd() < s.probability;
    // Always draw the magnitude so the stream position does not depend on the hit.
    const magnitudeDraw = rnd;
    if (s.kind === 'day_delay') {
      const m = minutes(sample(s.minutes, magnitudeDraw));
      if (hit && dayIds.has(s.dayId) && m > 0)
        out.push({ type: 'day.delay', dayId: s.dayId, minutes: m });
    } else if (s.kind === 'event_delay') {
      const m = minutes(sample(s.minutes, magnitudeDraw));
      if (hit && eventIds.has(s.eventId) && m > 0)
        out.push({ type: 'event.delay', eventId: s.eventId, minutes: m });
    } else if (s.kind === 'closure') {
      if (hit && eventIds.has(s.eventId)) out.push({ type: 'event.close', eventId: s.eventId });
    } else if (s.kind === 'cost_increase') {
      const pct = Math.max(0, Math.round(sample(s.pct, magnitudeDraw)));
      if (hit && chargeIds.has(s.chargeId) && pct > 0)
        out.push({ type: 'charge.increase', chargeId: s.chargeId, pct });
    } else if (s.kind === 'rain') {
      if (hit && dayIds.has(s.dayId)) out.push({ type: 'weather.rain', dayId: s.dayId });
    } else if (s.kind === 'late_participant') {
      const m = minutes(sample(s.minutes, magnitudeDraw));
      // Modelled as the day starting late for the group (the group waits for the late traveler).
      if (hit && dayIds.has(s.dayId) && m > 0)
        out.push({ type: 'day.delay', dayId: s.dayId, minutes: m });
    }
    if (out.length > before) fired.push(s.id);
  }
  return { perturbations: out, fired };
}

function judge(
  plan: PlanDocument,
  base: EngineResult,
  r: EngineResult,
  index: number,
  perturbations: Perturbation[],
  repaired: boolean,
): RunOutcome {
  const hard = r.issues.filter((i) => i.severity === 'hard');
  const budgetIssues = r.issues.filter((i) => i.ruleId === 'R-BUDGET-CEILING');
  const budgetUnknown = r.issues.some((i) => i.ruleId === 'R-EVID-BUDGET-UNCONFIRMED');
  const connIssues = hard.filter(
    (i) =>
      i.ruleId === 'R-CONN-MISSED' ||
      i.ruleId === 'R-CONN-BUFFER' ||
      i.ruleId === 'R-RETURN-DEADLINE',
  );
  const connUnknown = r.issues.some(
    (i) => i.ruleId === 'R-EVID-CONNECTION-UNKNOWN' || i.ruleId === 'R-EVID-RETURN-UNKNOWN',
  );
  const plannedStops = base.events
    .filter((e) => e.experience && e.status === 'scheduled')
    .map((e) => e.id);
  const completedStops = plannedStops.every(
    (id) => r.events.find((e) => e.id === id)?.status === 'scheduled',
  );
  const baseCost =
    base.participants.reduce((a, id) => a + (base.travelers[id]?.costMinor ?? 0), 0) /
    Math.max(1, base.participants.length);
  const runCost =
    r.participants.reduce((a, id) => a + (r.travelers[id]?.costMinor ?? 0), 0) /
    Math.max(1, r.participants.length);
  const dayOf = (eventIds: readonly string[]) =>
    eventIds
      .map((id) => plan.events.find((e) => e.id === id)?.dayId)
      .filter((x): x is string => !!x);
  return {
    index,
    perturbations,
    withinBudget: budgetIssues.length ? false : budgetUnknown ? null : true,
    returnWithBuffer: connIssues.length ? false : connUnknown ? null : true,
    completedStops,
    allConstraints: r.feasible,
    extraCostMinor: Math.round(runCost - baseCost),
    causes: [...new Set(hard.map((i) => i.ruleId))],
    fragileDays: [...new Set(hard.flatMap((i) => dayOf(i.eventIds)))],
    repaired,
  };
}

function sensitivity(cfg: Pick<StressConfig, 'shocks'>, outcomes: readonly RunOutcome[]) {
  return cfg.shocks
    .map((s) => {
      const withIt = outcomes.filter((o) => o.fired?.includes(s.id));
      const without = outcomes.filter((o) => !o.fired?.includes(s.id));
      return {
        shockId: s.id,
        fired: withIt.length,
        failedWhenFired: withIt.filter((o) => !o.allConstraints).length,
        notFired: without.length,
        failedWhenNotFired: without.filter((o) => !o.allConstraints).length,
      };
    })
    .filter((x) => x.fired > 0)
    .sort((a, b) => {
      const lift = (x: typeof a) =>
        x.failedWhenFired / x.fired - (x.notFired ? x.failedWhenNotFired / x.notFired : 0);
      return lift(b) - lift(a) || a.shockId.localeCompare(b.shockId);
    });
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

export interface RunOptions {
  /** Called every `progressEvery` runs; return false to cancel. */
  readonly onProgress?: (done: number, total: number) => boolean | void;
  readonly progressEvery?: number;
  readonly shouldCancel?: () => boolean;
}

export function runStress(
  plan: PlanDocument,
  priv: PrivateInputs,
  cfg: StressConfig,
  opts: RunOptions = {},
): { summary: StressSummary; outcomes: RunOutcome[] } {
  const runs = Math.max(0, Math.min(20_000, Math.floor(cfg.runs)));
  const base = evaluate(plan, priv, { scenario: cfg.baseScenario ?? [], locks: cfg.locks });
  const outcomes: RunOutcome[] = [];
  const shocksFired: Record<string, number> = {};
  let cancelled = false;
  for (let i = 0; i < runs; i++) {
    if (opts.shouldCancel?.()) {
      cancelled = true;
      break;
    }
    const { perturbations, fired } = drawPerturbations(plan, cfg, i);
    for (const f of fired) shocksFired[f] = (shocksFired[f] ?? 0) + 1;
    const scenario = [...(cfg.baseScenario ?? []), ...perturbations];
    let r = evaluate(plan, priv, { scenario, locks: cfg.locks });
    let repaired = false;
    if (cfg.repair && !r.feasible) {
      const rep = findRepairs(plan, priv, { scenario, locks: cfg.locks });
      if (rep.best) {
        r = rep.best.result;
        repaired = true;
      }
    }
    outcomes.push({ ...judge(plan, base, r, i, perturbations, repaired), fired });
    if (opts.onProgress && (i + 1) % (opts.progressEvery ?? 50) === 0) {
      if (opts.onProgress(i + 1, runs) === false) {
        cancelled = true;
        break;
      }
    }
  }
  return {
    summary: summarise(cfg, runs, outcomes, cancelled, base.engineVersion, shocksFired),
    outcomes,
  };
}

export interface AsyncRunOptions {
  readonly chunk?: number;
  readonly isCancelled?: () => Promise<boolean> | boolean;
  readonly onProgress?: (done: number, total: number) => void | Promise<void>;
  readonly deadlineMs?: number;
}

/**
 * Chunked, cancellable runner for workers: yields to the event loop between chunks so
 * cancellation, heartbeats and shutdown can be observed. Results equal runStress for the
 * same config because each run's randomness depends only on (seed, run index, shock id).
 */
export async function runStressAsync(
  plan: PlanDocument,
  priv: PrivateInputs,
  cfg: StressConfig,
  opts: AsyncRunOptions = {},
): Promise<{ summary: StressSummary; outcomes: RunOutcome[]; timedOut: boolean }> {
  const runs = Math.max(0, Math.min(20_000, Math.floor(cfg.runs)));
  const chunk = Math.max(1, opts.chunk ?? 100);
  const base = evaluate(plan, priv, { scenario: cfg.baseScenario ?? [], locks: cfg.locks });
  const outcomes: RunOutcome[] = [];
  const shocksFired: Record<string, number> = {};
  const started = Date.now();
  let cancelled = false;
  let timedOut = false;
  for (let i = 0; i < runs; i++) {
    if (i % chunk === 0 && i > 0) {
      await yieldToEventLoop();
      if (await opts.isCancelled?.()) {
        cancelled = true;
        break;
      }
      if (opts.deadlineMs !== undefined && Date.now() - started > opts.deadlineMs) {
        timedOut = true;
        cancelled = true;
        break;
      }
      await opts.onProgress?.(i, runs);
    }
    const { perturbations, fired } = drawPerturbations(plan, cfg, i);
    for (const f of fired) shocksFired[f] = (shocksFired[f] ?? 0) + 1;
    const scenario = [...(cfg.baseScenario ?? []), ...perturbations];
    let r = evaluate(plan, priv, { scenario, locks: cfg.locks });
    let repaired = false;
    if (cfg.repair && !r.feasible) {
      const rep = findRepairs(plan, priv, { scenario, locks: cfg.locks });
      if (rep.best) {
        r = rep.best.result;
        repaired = true;
      }
    }
    outcomes.push({ ...judge(plan, base, r, i, perturbations, repaired), fired });
  }
  await opts.onProgress?.(outcomes.length, runs);
  return {
    summary: summarise(cfg, runs, outcomes, cancelled, base.engineVersion, shocksFired),
    outcomes,
    timedOut,
  };
}

export function summarise(
  cfg: StressConfig,
  requested: number,
  outcomes: readonly RunOutcome[],
  cancelled: boolean,
  engineVersion: string,
  shocksFired: Record<string, number>,
): StressSummary {
  const tri = (f: (o: RunOutcome) => boolean | null) => ({
    yes: outcomes.filter((o) => f(o) === true).length,
    no: outcomes.filter((o) => f(o) === false).length,
    unknown: outcomes.filter((o) => f(o) === null).length,
  });
  const extras = outcomes.map((o) => o.extraCostMinor).sort((a, b) => a - b);
  const causes = new Map<string, number>();
  const days = new Map<string, number>();
  for (const o of outcomes) {
    for (const c of o.causes) causes.set(c, (causes.get(c) ?? 0) + 1);
    for (const d of o.fragileDays) days.set(d, (days.get(d) ?? 0) + 1);
  }
  const fragile = [...days.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  const min = extras[0] ?? 0;
  const max = extras[extras.length - 1] ?? 0;
  const bins = 10;
  const width = Math.max(1, Math.ceil((max - min + 1) / bins));
  const histogram = Array.from({ length: bins }, (_, i) => ({
    fromMinor: min + i * width,
    toMinor: min + (i + 1) * width,
    count: 0,
  }));
  for (const x of extras) histogram[Math.min(bins - 1, Math.floor((x - min) / width))]!.count++;
  const firstFail = outcomes.find((o) => !o.allConstraints);
  return {
    modelVersion: STRESS_MODEL_VERSION,
    engineVersion,
    seed: cfg.seed,
    requested,
    completed: outcomes.length,
    cancelled,
    counts: {
      withinBudget: tri((o) => o.withinBudget),
      returnWithBuffer: tri((o) => o.returnWithBuffer),
      completedStops: outcomes.filter((o) => o.completedStops).length,
      allConstraints: outcomes.filter((o) => o.allConstraints).length,
      repaired: outcomes.filter((o) => o.repaired).length,
    },
    extraCost: {
      meanMinor: extras.length ? Math.round(extras.reduce((a, b) => a + b, 0) / extras.length) : 0,
      p50: percentile(extras, 50),
      p90: percentile(extras, 90),
      p95: percentile(extras, 95),
      max,
    },
    histogram: histogram.filter((h) => h.count > 0 || extras.length === 0),
    causes: [...causes.entries()]
      .map(([ruleId, count]) => ({ ruleId, count }))
      .sort((a, b) => b.count - a.count || a.ruleId.localeCompare(b.ruleId)),
    fragileDay: fragile ? { dayId: fragile[0], failures: fragile[1] } : null,
    exampleFailure: firstFail ? firstFail.index : null,
    shocksFired,
    sensitivity: sensitivity(cfg, outcomes),
    assumptions: cfg.shocks.map((s) => describeShock(s)),
  };
}

export function describeShock(s: Shock): string {
  const pct = `${Math.round(s.probability * 100)}%`;
  const dist = (d: Distribution, unit: string) =>
    d.type === 'fixed'
      ? `${d.value} ${unit}`
      : d.type === 'uniform'
        ? `${d.min}–${d.max} ${unit} (uniform)`
        : `${d.min}–${d.max} ${unit}, most likely ${d.mode}`;
  switch (s.kind) {
    case 'day_delay':
      return `${pct} chance ${s.dayId} starts late by ${dist(s.minutes, 'min')} — ${s.source}`;
    case 'event_delay':
      return `${pct} chance ${s.eventId} runs late by ${dist(s.minutes, 'min')} — ${s.source}`;
    case 'closure':
      return `${pct} chance ${s.eventId} is closed — ${s.source}`;
    case 'cost_increase':
      return `${pct} chance ${s.chargeId} costs ${dist(s.pct, '%')} more — ${s.source}`;
    case 'rain':
      return `${pct} chance of rain on ${s.dayId} (one shared event for the day) — ${s.source}`;
    case 'late_participant':
      return `${pct} chance ${s.participantId} is late on ${s.dayId} by ${dist(s.minutes, 'min')} — ${s.source}`;
  }
}

/** Explainable defaults for the Jaipur-style plan. Sources are stated assumptions, not measurements. */
export function defaultShocks(plan: PlanDocument): Shock[] {
  const out: Shock[] = [];
  for (const d of plan.days) {
    out.push({
      id: `late-${d.id}`,
      kind: 'day_delay',
      dayId: d.id,
      probability: 0.3,
      minutes: { type: 'triangular', min: 0, mode: 20, max: 90 },
      source: 'Assumption: groups often start late',
    });
    out.push({
      id: `rain-${d.id}`,
      kind: 'rain',
      dayId: d.id,
      probability: 0.1,
      source: 'Assumption: February dry-season rain chance',
    });
  }
  for (const e of plan.events) {
    if (
      e.kind === 'transit' &&
      (e.mode === 'cab' || e.mode === 'auto' || e.mode === 'bus') &&
      !e.fixedStart
    ) {
      out.push({
        id: `traffic-${e.id}`,
        kind: 'event_delay',
        eventId: e.id,
        probability: 0.25,
        minutes: { type: 'triangular', min: 0, mode: 10, max: 30 },
        source: 'Assumption: urban traffic variation',
      });
    }
    if (e.kind === 'activity' && e.optional) {
      out.push({
        id: `closed-${e.id}`,
        kind: 'closure',
        eventId: e.id,
        probability: 0.05,
        source: 'Assumption: small venues close unexpectedly',
      });
    }
  }
  for (const c of plan.charges) {
    if (c.status === 'estimate' && c.amount)
      out.push({
        id: `cost-${c.id}`,
        kind: 'cost_increase',
        chargeId: c.id,
        probability: 0.2,
        pct: { type: 'uniform', min: 5, max: 25 },
        source: 'Assumption: estimates drift upward',
      });
  }
  return out;
}
