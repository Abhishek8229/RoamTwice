import { describe, expect, it } from 'vitest';
import {
  evaluate,
  scenarioFromActuals,
  type PlanDocument,
  type PlanEvent,
  type ScheduledEvent,
} from '../src';

const p = { label: 'simulated' as const, source: 'test' };
const Z = 'Asia/Kolkata';
const e = (x: Partial<PlanEvent> & Pick<PlanEvent, 'id'>): PlanEvent => ({
  dayId: 'd1',
  kind: 'activity',
  title: x.id,
  attendees: ['a'],
  after: [],
  durationMin: 60,
  provenance: p,
  ...x,
});
const doc: PlanDocument = {
  schemaVersion: 1,
  id: 't',
  title: 't',
  currency: 'INR',
  zone: Z,
  sample: true,
  travelers: [{ id: 'a', name: 'A', originPlaceId: 'x', color: '#000' }],
  places: [{ id: 'x', name: 'X', kind: 'city', lngLat: [0, 0], zone: Z, provenance: p }],
  days: [
    { id: 'd1', date: '2027-02-14', label: 'Sun', startTime: '09:00' },
    { id: 'd2', date: '2027-02-15', label: 'Mon', startTime: '09:00' },
  ],
  events: [
    e({ id: 'fort', title: 'Fort' }),
    e({ id: 'lunch', title: 'Lunch', after: ['fort'] }),
    e({ id: 'bazaar', title: 'Bazaar', after: ['lunch'] }),
    e({ id: 'tomorrow', title: 'Tomorrow', dayId: 'd2' }),
  ],
  charges: [],
  levers: [],
  routes: [],
};
const base = evaluate(doc, { budgets: {} });
const at = (id: string) => base.events.find((x) => x.id === id)!;
const iso = (ms: number) => new Date(ms).toISOString();
const run = (actuals: Parameters<typeof scenarioFromActuals>[0]['actuals'], now: number) =>
  scenarioFromActuals({ events: base.events, actuals, travelerId: 'a', now });

describe('replan from actuals (F10)', () => {
  it('turns a late check-in into a delay that pushes the rest of the day, with the reason', () => {
    const fort = at('fort');
    const r = run(
      [{ type: 'checkin', eventId: 'fort', observedAt: iso(fort.start + 40 * 60_000) }],
      fort.start + 45 * 60_000,
    );
    expect(r.dayId).toBe('d1');
    expect(r.behindMin).toBe(40);
    expect(r.scenario).toEqual([{ type: 'event.delay', eventId: 'fort', minutes: 40 }]);
    expect(r.reasons[0]).toMatch(/Fort running 40 min behind/);
    const replayed = evaluate(doc, { budgets: {} }, { scenario: r.scenario });
    const bazaar = replayed.events.find((x) => x.id === 'bazaar')!;
    expect((bazaar.start - at('bazaar').start) / 60_000).toBe(40);
    // Other days are untouched.
    expect(replayed.events.find((x) => x.id === 'tomorrow')!.start).toBe(at('tomorrow').start);
  });

  it('ignores small lateness, uses the latest record, and frees skipped future stops', () => {
    const fort = at('fort');
    const lunch = at('lunch');
    const small = run(
      [{ type: 'checkin', eventId: 'fort', observedAt: iso(fort.start + 5 * 60_000) }],
      fort.start + 10 * 60_000,
    );
    expect(small.scenario).toEqual([]);
    expect(small.behindMin).toBe(0);

    const r = run(
      [
        { type: 'checkin', eventId: 'fort', observedAt: iso(fort.start + 50 * 60_000) },
        // Lunch started on time, so the traveler has caught up: no delay is invented.
        { type: 'checkin', eventId: 'lunch', observedAt: iso(lunch.start) },
        { type: 'skip', eventId: 'bazaar', observedAt: iso(lunch.start + 5 * 60_000) },
        { type: 'note', eventId: 'lunch', observedAt: iso(lunch.start + 6 * 60_000) },
      ],
      lunch.start + 10 * 60_000,
    );
    expect(r.behindMin).toBe(0);
    expect(r.scenario).toEqual([{ type: 'event.close', eventId: 'bazaar' }]);
    expect(r.reasons).toEqual(['You skipped Bazaar, so its time is free.']);
  });

  it('uses the minutes of a "running late" record and never shifts a fixed booking from a tap', () => {
    const fort = at('fort');
    const delayed = run(
      [{ type: 'delay', eventId: 'fort', minutes: 30, observedAt: iso(fort.start) }],
      fort.start + 1,
    );
    expect(delayed.scenario).toEqual([{ type: 'event.delay', eventId: 'fort', minutes: 30 }]);

    const fixed: ScheduledEvent[] = base.events.map((x) =>
      x.id === 'fort' ? { ...x, fixed: true } : x,
    );
    const r = scenarioFromActuals({
      events: fixed,
      travelerId: 'a',
      now: fort.start + 60 * 60_000,
      actuals: [{ type: 'checkin', eventId: 'fort', observedAt: iso(fort.start + 45 * 60_000) }],
    });
    expect(r.scenario).toEqual([]);
  });
});
