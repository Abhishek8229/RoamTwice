import { allocateEqual, money } from './money';
import type {
  Charge,
  Day,
  Lever,
  Perturbation,
  PlanDocument,
  PlanEvent,
  Place,
  PrivateInputs,
  Traveler,
} from './plan';
import { clockToInstant, MINUTE, toInstant, toLocal } from './time';
import { hashOf } from './hash';
import { isStale, type Provenance } from './provenance';
import { RULES, type RuleId } from './rules';

export const ENGINE_VERSION = 'engine-1.2.0';

export type IssueSeverity = 'hard' | 'evidence' | 'soft';

export type IssueAction =
  | { readonly kind: 'jump'; readonly eventId: string }
  | { readonly kind: 'repair' }
  | { readonly kind: 'skip'; readonly eventId: string }
  | { readonly kind: 'add_evidence'; readonly targetId: string }
  | { readonly kind: 'edit_budget' }
  | { readonly kind: 'replace_stay'; readonly chargeId: string };

export interface Issue {
  readonly id: string;
  readonly ruleId: RuleId;
  readonly severity: IssueSeverity;
  /** Affected traveler; removed for unauthorised viewers when `private` is true. */
  readonly travelerId?: string;
  readonly eventIds: readonly string[];
  readonly required?: number;
  readonly available?: number;
  readonly unit?: 'min' | 'minor' | 'beds' | 'count';
  readonly message: string;
  readonly actions: readonly IssueAction[];
  /** Derived from a private input (budget ceiling). */
  readonly private?: boolean;
  readonly detail?: Readonly<Record<string, number | string>>;
}

export type EventStatus = 'scheduled' | 'skipped' | 'missed' | 'closed' | 'cancelled';

export interface ScheduledEvent {
  readonly id: string;
  readonly dayId: string;
  readonly kind: PlanEvent['kind'];
  readonly title: string;
  readonly status: EventStatus;
  /** Epoch ms. For uncertain events this is the earliest known bound. */
  readonly start: number;
  readonly end: number;
  readonly uncertain: boolean;
  readonly durationMin: number;
  readonly plannedDurationMin: number | null;
  readonly waitBeforeMin: number;
  readonly attendees: readonly string[];
  readonly placeId?: string;
  readonly fromPlaceId?: string;
  readonly toPlaceId?: string;
  readonly mode?: PlanEvent['mode'];
  readonly routeId?: string;
  readonly experience: boolean;
  readonly fixed: boolean;
  /** Minutes between predecessors' end and a fixed start (fixed events only). */
  readonly slackMin?: number;
}

export interface ChargeLine {
  readonly chargeId: string;
  readonly travelerId: string;
  readonly amountMinor: number | null;
  readonly title: string;
  readonly category: Charge['category'];
  readonly status: Charge['status'];
  /** Epoch ms when this line counts as spent in playback. */
  readonly spentAt: number;
  readonly kind: 'share' | 'penalty';
  readonly label: Charge['provenance']['label'];
}

export interface TravelerSummary {
  readonly travelerId: string;
  readonly withdrawn: boolean;
  readonly costMinor: number;
  readonly costKnown: boolean;
  readonly unknownChargeIds: readonly string[];
  readonly experienceMin: number;
  readonly transitMin: number;
  readonly walkMin: number;
  readonly eventIds: readonly string[];
  readonly lastEnd: number | null;
}

export interface EvaluateOptions {
  readonly scenario?: readonly Perturbation[];
  readonly choices?: readonly string[];
  readonly locks?: readonly string[];
  /**
   * Wall-clock instant for freshness checks (R-EVID-STALE). Omitted = no staleness check, so
   * pure evaluations stay independent of the current time.
   */
  readonly asOf?: number;
}

export interface EngineResult {
  readonly engineVersion: string;
  readonly inputHash: string;
  readonly currency: string;
  readonly participants: readonly string[];
  readonly withdrawn: readonly string[];
  readonly events: readonly ScheduledEvent[];
  readonly travelers: Readonly<Record<string, TravelerSummary>>;
  readonly lines: readonly ChargeLine[];
  readonly issues: readonly Issue[];
  readonly feasible: boolean;
  readonly complete: boolean;
  readonly tripStart: number;
  readonly tripEnd: number;
  readonly groupCostMinor: number;
  readonly groupCostKnown: boolean;
  readonly appliedChoices: readonly string[];
  readonly dayStarts: Readonly<Record<string, number>>;
}

interface Effective {
  participants: Set<string>;
  withdrawn: Set<string>;
  dayDelay: Map<string, number>;
  durationDelta: Map<string, number>;
  durationScale: Map<string, number>;
  closed: Set<string>;
  skipped: Set<string>;
  missedTransport: Set<string>;
  inactiveCharges: Set<string>;
  activatedCharges: Set<string>;
  unavailableCharges: Set<string>;
  chargeScale: Map<string, number>;
  budgetDelta: Map<string, number>;
  budgetDeltaAll: number;
  rainDays: Set<string>;
  lockViolations: string[];
}

const RAIN_SENSITIVE_MODES = new Set(['cab', 'auto', 'car', 'bus', 'walk']);

export function leverTargets(lever: Lever): string[] {
  switch (lever.kind) {
    case 'charge.swap':
      return [lever.chargeId, lever.replacementChargeId];
    case 'event.skip':
    case 'event.shorten':
      return [lever.eventId];
  }
}

export function implicitLevers(plan: PlanDocument, scenario: readonly Perturbation[]): Lever[] {
  const out: Lever[] = [];
  const eventsById = new Map(plan.events.map((e) => [e.id, e]));
  for (const p of scenario) {
    if (p.type === 'experience.add') {
      // The added stop is a wish, so the repair search may suggest dropping it again.
      const id = addedExperienceId(p);
      if (!out.some((l) => l.kind === 'event.skip' && l.eventId === id))
        out.push({
          id: `auto-skip-${id}`,
          kind: 'event.skip',
          eventId: id,
          label: `Skip ${p.title} (added)`,
        });
    }
    if (p.type === 'event.close') {
      const ev = eventsById.get(p.eventId);
      if (ev && !plan.levers.some((l) => l.kind === 'event.skip' && l.eventId === p.eventId)) {
        out.push({
          id: `auto-skip-${p.eventId}`,
          kind: 'event.skip',
          eventId: p.eventId,
          label: `Skip ${ev.title} (closed)`,
        });
      }
    }
    if (p.type === 'weather.rain') {
      for (const ev of plan.events) {
        if (
          ev.dayId === p.dayId &&
          ev.weatherSensitive &&
          !plan.levers.some((l) => l.kind === 'event.skip' && l.eventId === ev.id)
        ) {
          out.push({
            id: `auto-skip-${ev.id}`,
            kind: 'event.skip',
            eventId: ev.id,
            label: `Skip ${ev.title} (rain)`,
          });
        }
      }
    }
    if (p.type === 'charge.unavailable') {
      for (const c of plan.charges) {
        if (
          c.alternativeTo === p.chargeId &&
          !plan.levers.some((l) => l.kind === 'charge.swap' && l.replacementChargeId === c.id)
        ) {
          out.push({
            id: `auto-swap-${c.id}`,
            kind: 'charge.swap',
            chargeId: p.chargeId,
            replacementChargeId: c.id,
            label: `Switch to ${c.title}`,
          });
        }
      }
    }
  }
  return out;
}

export function allLevers(plan: PlanDocument, scenario: readonly Perturbation[]): Lever[] {
  return [...plan.levers, ...implicitLevers(plan, scenario)];
}

/** Stable id of the stop an `experience.add` what-if inserts. */
export const addedExperienceId = (p: { afterEventId: string; title: string }) =>
  `whatif-${p.afterEventId}-${hashOf(p.title).slice(0, 6)}`;

/**
 * Apply what-if additions (F03 "add an experience") to a copy of the plan: the new stop follows
 * the chosen stop, at the same place and with the same people, and everything that followed that
 * stop now follows the new one. The stored plan is never changed.
 */
export function withScenarioAdditions(
  plan: PlanDocument,
  scenario: readonly Perturbation[],
): PlanDocument {
  const adds = scenario.filter(
    (p): p is Extract<Perturbation, { type: 'experience.add' }> => p.type === 'experience.add',
  );
  if (!adds.length) return plan;
  let events = [...plan.events];
  for (const a of adds) {
    const base = events.find((e) => e.id === a.afterEventId);
    const id = addedExperienceId(a);
    if (!base || events.some((e) => e.id === id)) continue;
    const added: PlanEvent = {
      id,
      dayId: base.dayId,
      kind: 'activity',
      title: a.title,
      placeId: base.placeId ?? base.toPlaceId,
      attendees: base.attendees,
      after: [base.id],
      durationMin: a.durationMin,
      experience: true,
      provenance: { label: 'user_supplied', source: 'What-if: added experience' },
    };
    events = events.map((e) =>
      e.after.includes(base.id) ? { ...e, after: e.after.map((x) => (x === base.id ? id : x)) } : e,
    );
    events.splice(events.indexOf(base) + 1, 0, added);
  }
  return { ...plan, events };
}

function buildEffective(plan: PlanDocument, opts: EvaluateOptions): Effective {
  const scenario = opts.scenario ?? [];
  const locks = new Set(opts.locks ?? []);
  const eff: Effective = {
    participants: new Set(plan.travelers.map((t) => t.id)),
    withdrawn: new Set(),
    dayDelay: new Map(),
    durationDelta: new Map(),
    durationScale: new Map(),
    closed: new Set(),
    skipped: new Set(),
    missedTransport: new Set(),
    inactiveCharges: new Set(plan.charges.filter((c) => c.alternativeTo).map((c) => c.id)),
    activatedCharges: new Set(),
    unavailableCharges: new Set(),
    chargeScale: new Map(),
    budgetDelta: new Map(),
    budgetDeltaAll: 0,
    rainDays: new Set(),
    lockViolations: [],
  };
  for (const p of scenario) {
    switch (p.type) {
      case 'participant.withdraw':
        if (eff.participants.delete(p.participantId)) eff.withdrawn.add(p.participantId);
        break;
      case 'day.delay':
        eff.dayDelay.set(p.dayId, (eff.dayDelay.get(p.dayId) ?? 0) + p.minutes);
        break;
      case 'event.delay':
        eff.durationDelta.set(p.eventId, (eff.durationDelta.get(p.eventId) ?? 0) + p.minutes);
        break;
      case 'event.close':
        eff.closed.add(p.eventId);
        break;
      case 'weather.rain': {
        eff.rainDays.add(p.dayId);
        const scale = 1 + (p.slowdownPct ?? 20) / 100;
        for (const ev of plan.events) {
          if (ev.dayId !== p.dayId) continue;
          if (ev.mode && RAIN_SENSITIVE_MODES.has(ev.mode) && !ev.fixedStart)
            eff.durationScale.set(ev.id, scale);
          if (ev.weatherSensitive) eff.closed.add(ev.id);
        }
        break;
      }
      case 'budget.reduce':
        if (p.participantId)
          eff.budgetDelta.set(
            p.participantId,
            (eff.budgetDelta.get(p.participantId) ?? 0) - p.amountMinor,
          );
        else eff.budgetDeltaAll -= p.amountMinor;
        break;
      case 'charge.unavailable':
        eff.unavailableCharges.add(p.chargeId);
        eff.inactiveCharges.add(p.chargeId);
        break;
      case 'charge.increase':
        eff.chargeScale.set(p.chargeId, 1 + p.pct / 100);
        break;
      case 'transport.missed':
        eff.missedTransport.add(p.eventId);
        break;
    }
  }
  const levers = new Map(allLevers(plan, scenario).map((l) => [l.id, l]));
  for (const choiceId of opts.choices ?? []) {
    const lever = levers.get(choiceId);
    if (!lever) continue;
    if (leverTargets(lever).some((t) => locks.has(t))) {
      eff.lockViolations.push(lever.id);
      continue;
    }
    if (lever.kind === 'charge.swap') {
      eff.inactiveCharges.add(lever.chargeId);
      eff.inactiveCharges.delete(lever.replacementChargeId);
      eff.activatedCharges.add(lever.replacementChargeId);
    } else if (lever.kind === 'event.skip') {
      eff.skipped.add(lever.eventId);
    } else {
      eff.durationDelta.set(
        lever.eventId,
        (eff.durationDelta.get(lever.eventId) ?? 0) - lever.minutes,
      );
    }
  }
  return eff;
}

/** Kahn topological sort with document order as the stable tie-breaker. Returns null on a cycle. */
export function topoOrder(events: readonly PlanEvent[]): {
  order: PlanEvent[];
  cycle: string[] | null;
} {
  const index = new Map(events.map((e, i) => [e.id, i]));
  const indeg = new Map<string, number>();
  const children = new Map<string, string[]>();
  for (const e of events) {
    indeg.set(e.id, 0);
    children.set(e.id, []);
  }
  for (const e of events) {
    for (const p of e.after) {
      if (!index.has(p)) continue;
      indeg.set(e.id, (indeg.get(e.id) ?? 0) + 1);
      children.get(p)!.push(e.id);
    }
  }
  const ready = events.filter((e) => indeg.get(e.id) === 0).map((e) => index.get(e.id)!);
  ready.sort((a, b) => a - b);
  const order: PlanEvent[] = [];
  while (ready.length > 0) {
    const i = ready.shift()!;
    const e = events[i]!;
    order.push(e);
    for (const c of children.get(e.id)!) {
      const d = indeg.get(c)! - 1;
      indeg.set(c, d);
      if (d === 0) {
        const ci = index.get(c)!;
        let pos = ready.findIndex((x) => x > ci);
        if (pos === -1) pos = ready.length;
        ready.splice(pos, 0, ci);
      }
    }
  }
  if (order.length !== events.length) {
    return { order, cycle: events.filter((e) => (indeg.get(e.id) ?? 0) > 0).map((e) => e.id) };
  }
  return { order, cycle: null };
}

function overlapsOvernight(start: number, end: number, zone: string): boolean {
  // Check each local night window (23:00–05:00) touching the interval.
  if (end <= start) return false;
  const first = toLocal(start - 24 * 60 * MINUTE, zone).date;
  let date = first;
  for (let k = 0; k < 10; k++) {
    const nightStart = clockToInstant(date, '23:00', zone);
    const nightEnd = clockToInstant(date, '29:00', zone);
    if (nightStart >= end) break;
    if (start < nightEnd && nightStart < end) return true;
    date = toLocal(nightStart + 24 * 60 * MINUTE, zone).date;
  }
  return false;
}

interface WindowFit {
  start: number;
  durationMin: number;
  issue?: {
    ruleId: RuleId;
    severity: IssueSeverity;
    required?: number;
    available?: number;
    message: string;
  };
}

function fitOpeningHours(
  place: Place,
  earliest: number,
  durationMin: number,
  minDurationMin: number,
  flexible: boolean,
): WindowFit {
  if (place.hours === undefined) return { start: earliest, durationMin };
  if (place.hours === null) {
    return {
      start: earliest,
      durationMin,
      issue: {
        ruleId: 'R-EVID-HOURS-UNKNOWN',
        severity: 'evidence',
        message: `Opening hours for ${place.name} are unknown`,
      },
    };
  }
  const zone = place.zone;
  const local = toLocal(earliest, zone);
  const localDate = local.date;
  const prevDate = toLocal(earliest - 24 * 60 * MINUTE, zone).date;
  const windowsFor = (date: string) => {
    const exception = place.hours!.exceptions?.find((x) => x.date === date);
    if (exception?.closed)
      return { closed: true, windows: [] as { open: number; close: number; lastEntry: number }[] };
    const weekday = toLocal(clockToInstant(date, '12:00', zone), zone).weekday;
    const rules = (exception?.rules ?? place.hours!.rules).filter(
      (r) => !r.days || r.days.includes(weekday),
    );
    return {
      closed: false,
      windows: rules.map((r) => ({
        open: clockToInstant(date, r.open, zone),
        close: clockToInstant(date, r.close, zone),
        lastEntry: clockToInstant(date, r.lastEntry ?? r.close, zone),
      })),
    };
  };
  const today = windowsFor(localDate);
  const yesterday = windowsFor(prevDate);
  // Windows from the previous date matter only when they run past midnight.
  const windows = [...yesterday.windows, ...today.windows]
    .filter((w) => w.close > earliest)
    .sort((a, b) => a.open - b.open);
  if (windows.length === 0 && today.closed) {
    return {
      start: earliest,
      durationMin,
      issue: {
        ruleId: 'R-PLACE-CLOSED',
        severity: 'hard',
        message: `${place.name} is closed on ${localDate}`,
      },
    };
  }
  if (windows.length === 0 && today.windows.length === 0) {
    return {
      start: earliest,
      durationMin,
      issue: {
        ruleId: 'R-PLACE-CLOSED',
        severity: 'hard',
        message: `${place.name} is not open on this day`,
      },
    };
  }
  let lastWindowLastEntry = Math.max(
    0,
    ...[...yesterday.windows, ...today.windows]
      .filter((w) => w.lastEntry < earliest)
      .map((w) => w.lastEntry),
  );
  for (const w of windows) {
    lastWindowLastEntry = w.lastEntry;
    let start = earliest;
    if (start < w.open) {
      if (!flexible) continue;
      start = w.open;
    }
    if (start > w.lastEntry) continue;
    const room = Math.floor((w.close - start) / MINUTE);
    if (room >= durationMin) return { start, durationMin };
    if (room >= minDurationMin) {
      return {
        start,
        durationMin: room,
        issue: {
          ruleId: 'R-TIME-TRIMMED',
          severity: 'soft',
          required: durationMin,
          available: room,
          message: `${place.name} closes ${durationMin - room} min before the planned visit ends`,
        },
      };
    }
    return {
      start,
      durationMin,
      issue: {
        ruleId: 'R-TIME-CLOSING',
        severity: 'hard',
        required: minDurationMin,
        available: Math.max(0, room),
        message: `${place.name} closes before the minimum visit of ${minDurationMin} min`,
      },
    };
  }
  const late = Math.round((earliest - lastWindowLastEntry) / MINUTE);
  return {
    start: earliest,
    durationMin,
    issue: {
      ruleId: 'R-TIME-LAST-ENTRY',
      severity: 'hard',
      required: 0,
      available: -late,
      message: `Arrives ${late} min after last entry at ${place.name}`,
    },
  };
}

export function evaluate(
  plan: PlanDocument,
  priv: PrivateInputs,
  opts: EvaluateOptions = {},
): EngineResult {
  plan = withScenarioAdditions(plan, opts.scenario ?? []);
  const eff = buildEffective(plan, opts);
  const issues: Issue[] = [];
  const places = new Map(plan.places.map((p) => [p.id, p]));
  const days = new Map(plan.days.map((d) => [d.id, d]));
  const travelersById = new Map(plan.travelers.map((t) => [t.id, t]));
  const routeIds = new Set(plan.routes.map((r) => r.id));
  const dayStarts: Record<string, number> = {};
  for (const d of plan.days) {
    dayStarts[d.id] =
      toInstant({ date: d.date, time: d.startTime, zone: plan.zone }, 'compatible') +
      (eff.dayDelay.get(d.id) ?? 0) * MINUTE;
  }

  for (const id of eff.lockViolations) {
    issues.push(
      mkIssue('R-LOCK-VIOLATION', 'hard', [], `Change ${id} touches a protected item`, {
        actions: [],
      }),
    );
  }

  const { order, cycle } = topoOrder(plan.events);
  if (cycle) {
    issues.push(
      mkIssue('R-GRAPH-CYCLE', 'hard', cycle, 'The plan has circular dependencies between stops', {
        actions: cycle.slice(0, 1).map((id) => ({ kind: 'jump', eventId: id }) as const),
      }),
    );
  }

  const scheduled = new Map<string, ScheduledEvent>();
  const missedCascade = new Set<string>();

  for (const ev of order) {
    const day: Day | undefined = days.get(ev.dayId);
    const dayStart = dayStarts[ev.dayId] ?? 0;
    const attendees = ev.attendees.filter((a) => eff.participants.has(a));
    const preds = ev.after.map((id) => scheduled.get(id)).filter((x): x is ScheduledEvent => !!x);
    // Predecessors that carry none of this event's attendees (e.g. a withdrawn traveler's leg) do not constrain it.
    const relevantPreds = preds.filter(
      (p) =>
        p.status === 'skipped' ||
        p.attendees.length === 0 ||
        p.attendees.some((a) => attendees.includes(a)) ||
        attendees.length === 0,
    );
    let earliest = Math.max(dayStart, ...relevantPreds.map((p) => p.end));
    let uncertain = relevantPreds.some((p) => p.uncertain);
    const inheritsMiss = relevantPreds.some(
      (p) => p.status === 'missed' || missedCascade.has(p.id),
    );
    if (ev.notBefore && day)
      earliest = Math.max(earliest, clockToInstant(day.date, ev.notBefore, plan.zone));

    const experience = ev.experience ?? (ev.kind === 'activity' || ev.kind === 'meal');
    const base = {
      id: ev.id,
      dayId: ev.dayId,
      kind: ev.kind,
      title: ev.title,
      attendees,
      placeId: ev.placeId,
      fromPlaceId: ev.fromPlaceId,
      toPlaceId: ev.toPlaceId,
      mode: ev.mode,
      routeId: ev.routeId,
      experience,
      fixed: !!ev.fixedStart,
      plannedDurationMin: ev.durationMin,
    };

    if (attendees.length === 0 || eff.skipped.has(ev.id)) {
      scheduled.set(ev.id, {
        ...base,
        status: eff.skipped.has(ev.id) ? 'skipped' : 'cancelled',
        start: earliest,
        end: earliest,
        uncertain,
        durationMin: 0,
        waitBeforeMin: 0,
      });
      continue;
    }

    let durationMin: number;
    if (ev.durationMin === null) {
      durationMin = 0;
      uncertain = true;
      issues.push(
        mkIssue(
          'R-EVID-DURATION-UNKNOWN',
          'evidence',
          [ev.id],
          `Duration of “${ev.title}” is unknown; later times are uncertain until the next fixed booking`,
          {
            actions: [
              { kind: 'jump', eventId: ev.id },
              { kind: 'add_evidence', targetId: ev.id },
            ],
          },
        ),
      );
    } else {
      const scaled = Math.round(ev.durationMin * (eff.durationScale.get(ev.id) ?? 1));
      const delta = eff.durationDelta.get(ev.id) ?? 0;
      durationMin = Math.max(ev.minDurationMin ?? 0, scaled + delta, 0);
    }
    if (ev.routeId && !routeIds.has(ev.routeId))
      issues.push(
        mkIssue(
          'R-EVID-ROUTE-UNKNOWN',
          'evidence',
          [ev.id],
          `No route is known for “${ev.title}”; its travel time is not backed by a route`,
          {
            actions: [
              { kind: 'jump', eventId: ev.id },
              { kind: 'add_evidence', targetId: ev.id },
            ],
          },
        ),
      );

    let start = earliest;
    let status: EventStatus = 'scheduled';
    let slackMin: number | undefined;
    let waitBeforeMin = 0;

    if (ev.fixedStart && day) {
      const fixed = clockToInstant(day.date, ev.fixedStart, plan.zone);
      start = fixed;
      const buffer = ev.bufferBeforeMin ?? 0;
      if (inheritsMiss) {
        status = 'missed';
      } else if (eff.missedTransport.has(ev.id)) {
        status = 'missed';
        issues.push(
          mkIssue('R-CONN-MISSED', 'hard', [ev.id], `“${ev.title}” was missed`, {
            actions: [{ kind: 'jump', eventId: ev.id }, { kind: 'repair' }],
          }),
        );
      } else if (uncertain) {
        issues.push(
          mkIssue(
            'R-EVID-CONNECTION-UNKNOWN',
            'evidence',
            [ev.id],
            `Cannot confirm the connection to “${ev.title}” because an earlier duration is unknown`,
            {
              actions: [{ kind: 'jump', eventId: ev.id }],
            },
          ),
        );
        uncertain = false; // a fixed booking re-anchors the timeline
      } else {
        slackMin = Math.round((fixed - earliest) / MINUTE);
        const targetLatest = fixed - buffer * MINUTE;
        if (earliest > fixed) {
          status = 'missed';
          const missedBy = Math.round((earliest - fixed) / MINUTE);
          const targetBy = Math.round((earliest - targetLatest) / MINUTE);
          issues.push(
            mkIssue(
              'R-CONN-MISSED',
              'hard',
              [ev.id, ...ev.after],
              `“${ev.title}” is missed by ${missedBy} min (station target missed by ${targetBy} min)`,
              {
                required: buffer,
                available: slackMin,
                unit: 'min',
                detail: {
                  missedByMin: missedBy,
                  targetMissedByMin: targetBy,
                  arrival: earliest,
                  departure: fixed,
                  targetLatest,
                },
                actions: [{ kind: 'jump', eventId: ev.id }, { kind: 'repair' }],
              },
            ),
          );
        } else if (earliest > targetLatest) {
          const short = Math.round((earliest - targetLatest) / MINUTE);
          issues.push(
            mkIssue(
              'R-CONN-BUFFER',
              'hard',
              [ev.id, ...ev.after],
              `Only ${slackMin} min before “${ev.title}”; ${buffer} min required (${short} min short)`,
              {
                required: buffer,
                available: slackMin,
                unit: 'min',
                detail: { shortByMin: short, arrival: earliest, departure: fixed, targetLatest },
                actions: [{ kind: 'jump', eventId: ev.id }, { kind: 'repair' }],
              },
            ),
          );
        }
      }
    } else if (inheritsMiss) {
      status = 'missed';
    }

    if (status === 'missed' && inheritsMiss) missedCascade.add(ev.id);

    if (eff.closed.has(ev.id)) {
      status = 'closed';
      const reason =
        eff.rainDays.has(ev.dayId) && ev.weatherSensitive ? 'is not possible in rain' : 'is closed';
      issues.push(
        mkIssue(
          eff.rainDays.has(ev.dayId) ? 'R-WEATHER-BLOCKED' : 'R-PLACE-CLOSED',
          'hard',
          [ev.id],
          `“${ev.title}” ${reason}`,
          {
            actions: [
              { kind: 'jump', eventId: ev.id },
              { kind: 'skip', eventId: ev.id },
              { kind: 'repair' },
            ],
          },
        ),
      );
    } else if (ev.placeId && status === 'scheduled') {
      const place = places.get(ev.placeId);
      if (place) {
        const fit = fitOpeningHours(
          place,
          start,
          durationMin,
          ev.minDurationMin ?? durationMin,
          !ev.fixedStart,
        );
        waitBeforeMin = Math.round((fit.start - start) / MINUTE);
        start = fit.start;
        durationMin = fit.durationMin;
        if (fit.issue) {
          issues.push(
            mkIssue(fit.issue.ruleId, fit.issue.severity, [ev.id], fit.issue.message, {
              required: fit.issue.required,
              available: fit.issue.available,
              unit: 'min',
              actions: [
                { kind: 'jump', eventId: ev.id },
                ...(fit.issue.severity === 'hard' ? [{ kind: 'repair' } as const] : []),
              ],
            }),
          );
        }
      }
    }

    let end = start + durationMin * MINUTE;
    if (ev.kind === 'rest') {
      // Overnight rest lasts until the next day's (possibly delayed) start.
      const dayIdx = plan.days.findIndex((d) => d.id === ev.dayId);
      const next = plan.days[dayIdx + 1];
      if (next) end = Math.max(end, dayStarts[next.id] ?? end);
    }
    scheduled.set(ev.id, {
      ...base,
      status,
      start,
      end,
      uncertain,
      durationMin: Math.round((end - start) / MINUTE),
      waitBeforeMin,
      slackMin,
    });
  }

  const events = plan.events
    .map((e) => scheduled.get(e.id))
    .filter((x): x is ScheduledEvent => !!x);

  // Per-traveler summaries and preference rules.
  const travelers: Record<string, TravelerSummary> = {};
  for (const t of plan.travelers) {
    const mine = events
      .filter(
        (e) =>
          e.attendees.includes(t.id) &&
          (e.status === 'scheduled' || e.status === 'missed' || e.status === 'closed'),
      )
      .sort((a, b) => a.start - b.start || a.end - b.end);
    let experienceMin = 0;
    let transitMin = 0;
    let walkMin = 0;
    for (const e of mine) {
      if (e.status !== 'scheduled') continue;
      if (e.experience) experienceMin += e.durationMin;
      if (e.kind === 'transit' || e.kind === 'transfer') {
        transitMin += e.durationMin;
        if (e.mode === 'walk') walkMin += e.durationMin;
      }
    }
    const lastEnd = mine.length ? Math.max(...mine.map((e) => e.end)) : null;
    travelers[t.id] = {
      travelerId: t.id,
      withdrawn: eff.withdrawn.has(t.id),
      costMinor: 0,
      costKnown: true,
      unknownChargeIds: [],
      experienceMin,
      transitMin,
      walkMin,
      eventIds: mine.map((e) => e.id),
      lastEnd,
    };
    if (!eff.withdrawn.has(t.id)) checkTravelerPreferences(t, mine, plan, issues);
    if (!eff.withdrawn.has(t.id) && t.returnDeadline && mine.length) {
      const deadline = toInstant(t.returnDeadline, 'compatible');
      const final = mine[mine.length - 1]!;
      if (final.status === 'missed') {
        issues.push(
          mkIssue(
            'R-RETURN-DEADLINE',
            'hard',
            [final.id],
            `Return transport is missed; ${t.name}'s deadline cannot be confirmed`,
            {
              travelerId: t.id,
              actions: [{ kind: 'jump', eventId: final.id }, { kind: 'repair' }],
            },
          ),
        );
      } else if (final.end > deadline) {
        const late = Math.round((final.end - deadline) / MINUTE);
        issues.push(
          mkIssue(
            'R-RETURN-DEADLINE',
            'hard',
            [final.id],
            `${t.name} gets back ${late} min after their deadline`,
            {
              travelerId: t.id,
              required: 0,
              available: -late,
              unit: 'min',
              actions: [{ kind: 'jump', eventId: final.id }, { kind: 'repair' }],
            },
          ),
        );
      } else if (final.uncertain) {
        issues.push(
          mkIssue(
            'R-EVID-RETURN-UNKNOWN',
            'evidence',
            [final.id],
            `${t.name}'s return time is uncertain`,
            { travelerId: t.id, actions: [{ kind: 'jump', eventId: final.id }] },
          ),
        );
      }
    }
  }

  // Charges, allocation and capacity.
  const tripStart = events.length
    ? Math.min(...events.filter((e) => e.status !== 'cancelled').map((e) => e.start))
    : 0;
  const tripEnd = events.length ? Math.max(...events.map((e) => e.end)) : 0;
  const lines: ChargeLine[] = [];
  const participantsSorted = [...eff.participants].sort();
  const eventStatus = new Map(events.map((e) => [e.id, e]));

  for (const c of plan.charges) {
    const active = !eff.inactiveCharges.has(c.id);
    const linkedEvent = c.eventId ? eventStatus.get(c.eventId) : undefined;
    const eventGone =
      !!linkedEvent && (linkedEvent.status === 'skipped' || linkedEvent.status === 'cancelled');
    const beneficiaries = c.beneficiaries.filter((b) => eff.participants.has(b)).sort();
    const spentAt = c.paidAt === 'before_trip' || !linkedEvent ? tripStart : linkedEvent.start;
    // Withdrawn beneficiaries may still owe a non-refundable penalty.
    if (active && c.cancellationPenaltyMinor) {
      for (const w of [...eff.withdrawn].sort()) {
        if (c.beneficiaries.includes(w)) {
          lines.push({
            chargeId: c.id,
            travelerId: w,
            amountMinor: c.cancellationPenaltyMinor,
            title: `${c.title} (cancellation)`,
            category: c.category,
            status: c.status,
            spentAt: tripStart,
            kind: 'penalty',
            label: c.provenance.label,
          });
        }
      }
    }
    if (!active || eventGone || beneficiaries.length === 0) continue;
    if (c.amount === null) {
      for (const b of beneficiaries)
        lines.push({
          chargeId: c.id,
          travelerId: b,
          amountMinor: null,
          title: c.title,
          category: c.category,
          status: c.status,
          spentAt,
          kind: 'share',
          label: 'unknown',
        });
      issues.push(
        mkIssue(
          'R-EVID-FARE-UNKNOWN',
          'evidence',
          c.eventId ? [c.eventId] : [],
          `Price of “${c.title}” is unknown; totals show the known subtotal`,
          {
            actions: [
              { kind: 'add_evidence', targetId: c.id },
              ...(c.eventId ? [{ kind: 'jump', eventId: c.eventId } as const] : []),
            ],
          },
        ),
      );
      continue;
    }
    const scale = eff.chargeScale.get(c.id) ?? 1;
    const unit = money(Math.round(c.amount.amountMinor * scale), c.amount.currency);
    let shares: number[];
    if (c.basis === 'per_person') {
      shares = beneficiaries.map(() => unit.amountMinor);
    } else if (c.basis === 'per_room') {
      const rooms = Math.ceil(beneficiaries.length / Math.max(1, c.roomCapacity ?? 2));
      shares = allocateEqual(
        money(unit.amountMinor * rooms, unit.currency),
        beneficiaries.length,
      ).map((m) => m.amountMinor);
    } else {
      shares = allocateEqual(unit, beneficiaries.length).map((m) => m.amountMinor);
    }
    beneficiaries.forEach((b, i) =>
      lines.push({
        chargeId: c.id,
        travelerId: b,
        amountMinor: shares[i]!,
        title: c.title,
        category: c.category,
        status: c.status,
        spentAt,
        kind: 'share',
        label: c.provenance.label,
      }),
    );
    if (
      c.category === 'stay' &&
      c.capacity !== undefined &&
      c.basis !== 'per_room' &&
      c.capacity < beneficiaries.length
    ) {
      issues.push(
        mkIssue(
          'R-CAP-BEDS',
          'hard',
          c.eventId ? [c.eventId] : [],
          `“${c.title}” sleeps ${c.capacity}; ${beneficiaries.length} travelers need beds`,
          {
            required: beneficiaries.length,
            available: c.capacity,
            unit: 'beds',
            actions: [{ kind: 'replace_stay', chargeId: c.id }, { kind: 'repair' }],
          },
        ),
      );
    }
  }
  for (const id of eff.unavailableCharges) {
    const c = plan.charges.find((x) => x.id === id);
    if (!c || c.category !== 'stay') continue;
    const replaced = plan.charges.some(
      (x) => x.alternativeTo === id && eff.activatedCharges.has(x.id),
    );
    if (!replaced) {
      issues.push(
        mkIssue(
          'R-STAY-UNAVAILABLE',
          'hard',
          [],
          `“${c.title}” is no longer available and no replacement is selected`,
          { actions: [{ kind: 'replace_stay', chargeId: c.id }, { kind: 'repair' }] },
        ),
      );
    }
  }

  let groupCostMinor = 0;
  let groupCostKnown = true;
  for (const l of lines) {
    const s = travelers[l.travelerId] as
      { costMinor: number; costKnown: boolean; unknownChargeIds: string[] } | undefined;
    if (!s) continue;
    if (l.amountMinor === null) {
      s.costKnown = false;
      s.unknownChargeIds.push(l.chargeId);
      groupCostKnown = false;
    } else {
      s.costMinor += l.amountMinor;
      groupCostMinor += l.amountMinor;
    }
  }

  // Private budget ceilings (inclusive).
  for (const id of participantsSorted) {
    const ceiling = priv.budgets[id];
    if (!ceiling) continue;
    const limit = ceiling.amountMinor + (eff.budgetDelta.get(id) ?? 0) + eff.budgetDeltaAll;
    const s = travelers[id]!;
    const name = travelersById.get(id)?.name ?? id;
    if (s.costMinor > limit) {
      issues.push(
        mkIssue(
          'R-BUDGET-CEILING',
          'hard',
          [],
          `${name}'s share is over their private ceiling by ${formatMinor(s.costMinor - limit, plan.currency)}`,
          {
            travelerId: id,
            required: limit,
            available: s.costMinor,
            unit: 'minor',
            private: true,
            actions: [{ kind: 'repair' }, { kind: 'edit_budget' }],
          },
        ),
      );
    } else if (!s.costKnown) {
      issues.push(
        mkIssue(
          'R-EVID-BUDGET-UNCONFIRMED',
          'evidence',
          [],
          `${name}'s share cannot be confirmed within budget while prices are missing`,
          { travelerId: id, private: true, actions: [] },
        ),
      );
    }
  }

  if (opts.asOf !== undefined) issues.push(...staleFacts(plan, opts.asOf));
  const sortedIssues = sortIssues(issues);
  return {
    engineVersion: ENGINE_VERSION,
    inputHash: hashOf({
      plan,
      budgets: Object.fromEntries(Object.entries(priv.budgets).map(([k, v]) => [k, hashOf(v)])),
      opts,
      v: ENGINE_VERSION,
    }),
    currency: plan.currency,
    participants: participantsSorted,
    withdrawn: [...eff.withdrawn].sort(),
    events,
    travelers,
    lines,
    issues: sortedIssues,
    feasible: !sortedIssues.some((i) => i.severity === 'hard'),
    complete: !sortedIssues.some((i) => i.severity === 'evidence'),
    tripStart,
    tripEnd,
    groupCostMinor,
    groupCostKnown,
    appliedChoices: (opts.choices ?? []).filter((c) => !eff.lockViolations.includes(c)),
    dayStarts,
  };
}

function checkTravelerPreferences(
  t: Traveler,
  mine: readonly ScheduledEvent[],
  plan: PlanDocument,
  issues: Issue[],
): void {
  const scheduledMine = mine.filter((e) => e.status === 'scheduled');
  if (t.avoidOvernight?.length) {
    for (const e of scheduledMine) {
      if (
        e.mode &&
        t.avoidOvernight.includes(e.mode) &&
        overlapsOvernight(e.start, e.end, plan.zone)
      ) {
        issues.push(
          mkIssue(
            'R-PREF-OVERNIGHT',
            t.avoidOvernightHard ? 'hard' : 'soft',
            [e.id],
            `${t.name} asked to avoid overnight ${e.mode} travel`,
            {
              travelerId: t.id,
              actions: [{ kind: 'jump', eventId: e.id }],
            },
          ),
        );
      }
    }
  }
  if (t.maxContinuousSittingMin) {
    let run = 0;
    let runIds: string[] = [];
    let lastEnd = -Infinity;
    const flush = () => {
      if (run > t.maxContinuousSittingMin!) {
        issues.push(
          mkIssue(
            'R-PREF-SITTING',
            'soft',
            runIds,
            `${t.name} would sit for ${run} min without a break (limit ${t.maxContinuousSittingMin} min)`,
            {
              travelerId: t.id,
              required: t.maxContinuousSittingMin,
              available: run,
              unit: 'min',
              actions: [{ kind: 'jump', eventId: runIds[0]! }],
            },
          ),
        );
      }
    };
    for (const e of scheduledMine) {
      const seated = (e.kind === 'transit' || e.kind === 'transfer') && e.mode !== 'walk';
      if (!seated) {
        if (e.start - lastEnd >= 15 * MINUTE || e.durationMin >= 15) {
          flush();
          run = 0;
          runIds = [];
        }
        continue;
      }
      if (e.start - lastEnd >= 15 * MINUTE) {
        flush();
        run = 0;
        runIds = [];
      }
      run += e.durationMin;
      runIds.push(e.id);
      lastEnd = e.end;
    }
    flush();
  }
  // Meal breaks: a long day of stops with no meal for more than six hours gets a soft warning.
  {
    const MEAL_GAP_MIN = 360;
    const byDay = new Map<string, ScheduledEvent[]>();
    for (const e of scheduledMine) byDay.set(e.dayId, [...(byDay.get(e.dayId) ?? []), e]);
    for (const [, evs] of byDay) {
      if (evs.filter((e) => e.experience && e.kind !== 'meal').length < 2) continue;
      const sorted = [...evs].sort((a, b) => a.start - b.start);
      let since = sorted[0]!.start;
      let stretch: ScheduledEvent[] = [];
      let worst: { min: number; ids: string[] } | null = null;
      const close = (at: number) => {
        const min = Math.round((at - since) / MINUTE);
        if (min > MEAL_GAP_MIN && (!worst || min > worst.min))
          worst = { min, ids: stretch.filter((e) => e.experience).map((e) => e.id) };
      };
      for (const e of sorted) {
        if (e.kind === 'meal') {
          close(e.start);
          since = e.end;
          stretch = [];
        } else stretch.push(e);
      }
      close(Math.max(...sorted.map((e) => e.end)));
      const w = worst as { min: number; ids: string[] } | null;
      if (w && w.ids.length)
        issues.push(
          mkIssue(
            'R-PREF-MEAL',
            'soft',
            w.ids,
            `${t.name} goes ${Math.floor(w.min / 60)} h ${w.min % 60} min without a meal break`,
            {
              travelerId: t.id,
              required: MEAL_GAP_MIN,
              available: w.min,
              unit: 'min',
              actions: [{ kind: 'jump', eventId: w.ids[0]! }],
            },
          ),
        );
    }
  }
  if (t.restMinPerDay) {
    // Free time = rest stops plus idle gaps between this traveler's stops on that day.
    const byDay = new Map<string, ScheduledEvent[]>();
    for (const e of scheduledMine) byDay.set(e.dayId, [...(byDay.get(e.dayId) ?? []), e]);
    for (const [, evs] of byDay) {
      if (!evs.some((e) => e.experience)) continue;
      const sorted = [...evs].sort((a, b) => a.start - b.start);
      let free = 0;
      let lastEnd = sorted[0]!.start;
      for (const e of sorted) {
        free += Math.max(0, e.start - lastEnd) / MINUTE;
        if (e.kind === 'rest') free += e.durationMin;
        lastEnd = Math.max(lastEnd, e.end);
      }
      free = Math.round(free);
      if (free < t.restMinPerDay) {
        const ids = sorted.filter((e) => e.experience).map((e) => e.id);
        issues.push(
          mkIssue(
            'R-PREF-REST',
            'soft',
            ids,
            `${t.name} gets ${free} min of free time on this day (wants ${t.restMinPerDay} min)`,
            {
              travelerId: t.id,
              required: t.restMinPerDay,
              available: free,
              unit: 'min',
              actions: [{ kind: 'jump', eventId: ids[0]! }],
            },
          ),
        );
      }
    }
  }
  if (t.maxWalkMinPerDay) {
    const byDay = new Map<string, { min: number; ids: string[] }>();
    for (const e of scheduledMine) {
      if (e.mode !== 'walk') continue;
      const d = byDay.get(e.dayId) ?? { min: 0, ids: [] };
      d.min += e.durationMin;
      d.ids.push(e.id);
      byDay.set(e.dayId, d);
    }
    for (const [, d] of byDay) {
      if (d.min > t.maxWalkMinPerDay) {
        issues.push(
          mkIssue(
            'R-PREF-WALKING',
            'soft',
            d.ids,
            `${t.name} walks ${d.min} min in a day (comfortable: ${t.maxWalkMinPerDay} min)`,
            {
              travelerId: t.id,
              required: t.maxWalkMinPerDay,
              available: d.min,
              unit: 'min',
              actions: [{ kind: 'jump', eventId: d.ids[0]! }],
            },
          ),
        );
      }
    }
  }
}

/** Facts whose provenance says they expire (maxAgeHours since retrievedAt) and have expired. */
export function staleFacts(plan: PlanDocument, asOf: number): Issue[] {
  const out: Issue[] = [];
  const check = (p: Provenance | undefined, what: string, eventIds: string[], targetId: string) => {
    if (!p || !isStale(p, asOf) || !p.maxAgeHours) return;
    const age = Math.max(0, (asOf - Date.parse(p.retrievedAt!)) / 3_600_000) || 0;
    out.push(
      mkIssue(
        'R-EVID-STALE',
        'evidence',
        eventIds,
        `${what} was retrieved ${Math.floor(age)} h ago from ${p.source} (valid for ${p.maxAgeHours} h); check it again`,
        {
          available: Math.floor(age * 60),
          required: p.maxAgeHours * 60,
          unit: 'min',
          actions: [
            ...(eventIds[0] ? [{ kind: 'jump' as const, eventId: eventIds[0] }] : []),
            { kind: 'add_evidence' as const, targetId },
          ],
        },
      ),
    );
  };
  for (const c of plan.charges)
    check(c.provenance, `The price of “${c.title}”`, c.eventId ? [c.eventId] : [], c.id);
  for (const p of plan.places) {
    const at = plan.events.filter((e) => e.placeId === p.id).map((e) => e.id);
    if (p.hours) check(p.hours.provenance, `Opening hours of ${p.name}`, at, p.id);
  }
  for (const e of plan.events) if (e.fixedStart) check(e.provenance, `“${e.title}”`, [e.id], e.id);
  return out;
}

function formatMinor(minor: number, currency: string): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(minor / 100);
}

function mkIssue(
  ruleId: RuleId,
  severity: IssueSeverity,
  eventIds: readonly string[],
  message: string,
  extra: Partial<Omit<Issue, 'ruleId' | 'severity' | 'eventIds' | 'message' | 'id'>> & {
    actions: readonly IssueAction[];
  },
): Issue {
  const subject = extra.travelerId ?? 'group';
  return {
    id: `${ruleId}:${subject}:${eventIds.join('+') || '-'}`,
    ruleId,
    severity,
    eventIds,
    message,
    ...extra,
  };
}

const SEVERITY_ORDER: Record<IssueSeverity, number> = { hard: 0, evidence: 1, soft: 2 };

export function sortIssues(issues: readonly Issue[]): Issue[] {
  const seen = new Set<string>();
  return [...issues]
    .filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true)))
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
        RULES[a.ruleId].order - RULES[b.ruleId].order ||
        a.id.localeCompare(b.id),
    );
}

/** Remove private detail from issues for a viewer who is not the affected traveler. */
export function redactIssues(issues: readonly Issue[], viewerTravelerId: string | null): Issue[] {
  // Other travelers' private issues of one rule collapse into a single group issue placed after
  // the viewer's own issues of that rule. Per-traveler ids, order or positions would identify
  // whom they concern, because traveler ids are visible in the plan.
  const kept: Issue[] = [];
  const groups = new Map<string, Issue[]>();
  for (const i of issues) {
    if (!i.private || (viewerTravelerId && i.travelerId === viewerTravelerId)) kept.push(i);
    else groups.set(i.ruleId, [...(groups.get(i.ruleId) ?? []), i]);
  }
  const grouped: Issue[] = [...groups.entries()].map(([ruleId, list]) => {
    const n = list.length;
    const actions = new Map<string, IssueAction>();
    for (const a of list.flatMap((x) => x.actions))
      if (a.kind === 'repair') actions.set(JSON.stringify(a), a);
    return {
      id: `${ruleId}:redacted`,
      ruleId: ruleId as RuleId,
      severity: list[0]!.severity,
      eventIds: [...new Set(list.flatMap((x) => x.eventIds))].sort(),
      message:
        ruleId === 'R-BUDGET-CEILING'
          ? n === 1
            ? 'A traveler’s private budget is exceeded by this plan'
            : `${n} travelers’ private budgets are exceeded by this plan`
          : n === 1
            ? 'A traveler’s private constraint is affected'
            : `${n} travelers’ private constraints are affected`,
      actions: [...actions.values()],
      private: true,
    };
  });
  // Stable sort by severity and rule only, so group placement never depends on hidden ids.
  return [...kept, ...grouped].sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      RULES[a.ruleId].order - RULES[b.ruleId].order,
  );
}
export function eventById(result: EngineResult, id: string): ScheduledEvent | undefined {
  return result.events.find((e) => e.id === id);
}

export function travelerCost(result: EngineResult, travelerId: string): number {
  return result.travelers[travelerId]?.costMinor ?? 0;
}

export type { Charge, Lever, PlanDocument, PrivateInputs };
