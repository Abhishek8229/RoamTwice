import type { ScheduledEvent } from './engine';

/**
 * Post-trip learning (F08). Compares what one traveler planned with what they recorded and proposes
 * specific, explainable preference updates. Suggestions are only proposals: nothing is saved until the
 * traveler accepts one, and declining leaves the profile (and later trips) untouched.
 *
 * Inputs are explicit observations (check-ins, skips, delays); there is no medical or behavioural
 * inference beyond the counts quoted in each reason.
 */

export interface ObservedActual {
  readonly type: 'checkin' | 'skip' | 'delay' | 'note' | 'arrival' | 'correction' | string;
  readonly eventId?: string | null;
  readonly minutes?: number | null;
}

export interface LearnablePrefs {
  readonly pace?: 'relaxed' | 'balanced' | 'packed';
  readonly maxWalkMinPerDay?: number;
  readonly restMinPerDay?: number;
}

export interface PreferenceSuggestion {
  readonly id: string;
  readonly field: 'pace' | 'maxWalkMinPerDay' | 'restMinPerDay';
  readonly value: string | number;
  readonly previous: string | number | null;
  readonly reason: string;
  /** Observations backing the suggestion (counts, not raw locations). */
  readonly evidence: { readonly planned: number; readonly observed: number; readonly unit: string };
}

const roundTo = (n: number, step: number) => Math.round(n / step) * step;

export function suggestPreferenceUpdates(input: {
  readonly tripId: string;
  readonly travelerId: string;
  readonly events: readonly ScheduledEvent[];
  readonly actuals: readonly ObservedActual[];
  readonly current: LearnablePrefs;
}): PreferenceSuggestion[] {
  const { travelerId, current } = input;
  const mine = input.events.filter(
    (e) => e.attendees.includes(travelerId) && e.status !== 'cancelled',
  );
  const byId = new Map(mine.map((e) => [e.id, e]));
  const recorded = input.actuals.filter((a) => a.eventId && byId.has(a.eventId));
  // Corrections and repeated taps collapse to the latest record per event.
  const last = new Map<string, ObservedActual>();
  for (const a of recorded) if (a.type !== 'note') last.set(a.eventId!, a);
  const out: PreferenceSuggestion[] = [];
  const id = (field: string) => `${input.tripId}:${field}`;

  // 1. Skipped experiences → a calmer pace.
  const experiences = mine.filter((e) => e.experience);
  const skipped = experiences.filter((e) => last.get(e.id)?.type === 'skip');
  const answered = experiences.filter((e) => last.has(e.id));
  if (
    skipped.length >= 2 &&
    answered.length >= 3 &&
    skipped.length / answered.length >= 0.25 &&
    current.pace !== 'relaxed'
  ) {
    const next = current.pace === 'packed' ? 'balanced' : 'relaxed';
    out.push({
      id: id('pace'),
      field: 'pace',
      value: next,
      previous: current.pace ?? null,
      reason: `You skipped ${skipped.length} of ${answered.length} planned stops you recorded. A ${next} pace plans fewer stops per day.`,
      evidence: { planned: answered.length, observed: skipped.length, unit: 'stops' },
    });
  }

  // 2. Skipped stops on the most walking-heavy days → a lower comfortable walking limit.
  const walkByDay = new Map<string, number>();
  for (const e of mine)
    if (e.mode === 'walk') walkByDay.set(e.dayId, (walkByDay.get(e.dayId) ?? 0) + e.durationMin);
  const skippedDays = new Set(skipped.map((e) => e.dayId));
  const heavySkipped = [...skippedDays].map((d) => walkByDay.get(d) ?? 0).filter((m) => m > 0);
  const easyDays = [...walkByDay.entries()]
    .filter(([d]) => !skippedDays.has(d) && answered.some((e) => e.dayId === d))
    .map(([, m]) => m);
  if (heavySkipped.length && easyDays.length) {
    const lightestSkipped = Math.min(...heavySkipped);
    const comfortable = Math.max(...easyDays);
    const limit = Math.max(10, roundTo(comfortable, 5));
    if (
      lightestSkipped > comfortable &&
      (current.maxWalkMinPerDay === undefined || limit < current.maxWalkMinPerDay)
    ) {
      out.push({
        id: id('maxWalkMinPerDay'),
        field: 'maxWalkMinPerDay',
        value: limit,
        previous: current.maxWalkMinPerDay ?? null,
        reason: `Stops were skipped on days with ${lightestSkipped}+ min of planned walking, but not on days with up to ${comfortable} min.`,
        evidence: { planned: lightestSkipped, observed: comfortable, unit: 'min walking per day' },
      });
    }
  }

  // 3. Repeated lateness → more rest/buffer time each day.
  const delays = [...last.values()].filter((a) => a.type === 'delay' && (a.minutes ?? 0) > 0);
  if (delays.length >= 2) {
    const total = delays.reduce((s, a) => s + (a.minutes ?? 0), 0);
    const days = new Set(delays.map((a) => byId.get(a.eventId!)!.dayId)).size;
    // Round up to the next 15 minutes so the slack covers the average observed lateness.
    const perDay = Math.min(600, Math.ceil(total / Math.max(1, days) / 15) * 15);
    const previous = current.restMinPerDay ?? 0;
    if (perDay > previous) {
      out.push({
        id: id('restMinPerDay'),
        field: 'restMinPerDay',
        value: perDay,
        previous: current.restMinPerDay ?? null,
        reason: `You recorded running late ${delays.length} times (${total} min over ${days} day${days === 1 ? '' : 's'}). Planning ${perDay} min of slack per day absorbs that.`,
        evidence: { planned: previous, observed: perDay, unit: 'min slack per day' },
      });
    }
  }
  return out;
}
