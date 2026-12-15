import type { ScheduledEvent } from './engine';
import type { Perturbation } from './plan';

/**
 * Replan from actuals (F10). Turns what a traveler recorded today (late check-ins, "running late",
 * skips) into a what-if scenario that the normal repair search can resolve. The scenario only
 * restates observations; it never invents delays. Every perturbation carries a one-line reason.
 */
export interface RecordedActual {
  readonly type: string;
  readonly eventId?: string | null;
  readonly observedAt: string;
  readonly minutes?: number | null;
}

export interface ReplanScenario {
  readonly dayId: string | null;
  /** Minutes behind the plan at the latest observation (0 when on time or unknown). */
  readonly behindMin: number;
  readonly scenario: Perturbation[];
  readonly reasons: string[];
}

/** Lateness below this is noise (walking from the gate, a slow tap) and is ignored. */
export const REPLAN_MIN_LATENESS = 10;

export function scenarioFromActuals(input: {
  readonly events: readonly ScheduledEvent[];
  readonly actuals: readonly RecordedActual[];
  readonly travelerId: string;
  readonly now: number;
}): ReplanScenario {
  const mine = input.events
    .filter((e) => e.attendees.includes(input.travelerId) && e.status !== 'cancelled')
    .sort((a, b) => a.start - b.start);
  const byId = new Map(mine.map((e) => [e.id, e]));
  // Today = the day of the event in progress, else the next one, else the last one.
  const anchor =
    mine.find((e) => e.start <= input.now && input.now < e.end) ??
    mine.find((e) => e.start > input.now) ??
    mine.at(-1);
  const dayId = anchor?.dayId ?? null;
  if (!dayId) return { dayId, behindMin: 0, scenario: [], reasons: [] };

  // Latest record per event wins (a correction or a second tap replaces the first).
  const latest = new Map<string, RecordedActual>();
  for (const a of [...input.actuals].sort(
    (x, y) => Date.parse(x.observedAt) - Date.parse(y.observedAt),
  )) {
    const ev = a.eventId ? byId.get(a.eventId) : undefined;
    if (ev && ev.dayId === dayId && a.type !== 'note') latest.set(ev.id, a);
  }

  const scenario: Perturbation[] = [];
  const reasons: string[] = [];
  let behindMin = 0;
  let lateAt: ScheduledEvent | undefined;
  for (const [eventId, a] of latest) {
    const ev = byId.get(eventId)!;
    if (a.type === 'skip') {
      if (ev.end > input.now && !ev.fixed) {
        scenario.push({ type: 'event.close', eventId });
        reasons.push(`You skipped ${ev.title}, so its time is free.`);
      }
      continue;
    }
    let late = 0;
    if (a.type === 'delay') late = Math.max(0, a.minutes ?? 0);
    else if ((a.type === 'checkin' || a.type === 'arrival') && !ev.fixed)
      // A fixed booking leaves on time whatever time the traveler tapped "check in".
      late = Math.round((Date.parse(a.observedAt) - ev.start) / 60_000);
    // The most recent observation describes where the traveler is now.
    if (!lateAt || ev.start >= lateAt.start) {
      lateAt = ev;
      behindMin = Math.max(0, late);
    }
  }
  if (lateAt && behindMin >= REPLAN_MIN_LATENESS) {
    // Extending the event that ran late pushes everything after it by the same amount.
    scenario.unshift({ type: 'event.delay', eventId: lateAt.id, minutes: behindMin });
    reasons.unshift(`You recorded ${lateAt.title} running ${behindMin} min behind the plan.`);
  } else behindMin = 0;
  return { dayId, behindMin, scenario, reasons };
}
