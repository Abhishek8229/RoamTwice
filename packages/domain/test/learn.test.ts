import { describe, expect, it } from 'vitest';
import { suggestPreferenceUpdates, type ScheduledEvent } from '../src';

const ev = (id: string, dayId: string, over: Partial<ScheduledEvent> = {}): ScheduledEvent => ({
  id,
  dayId,
  kind: 'activity',
  title: id,
  status: 'scheduled',
  start: 0,
  end: 0,
  uncertain: false,
  durationMin: 60,
  plannedDurationMin: 60,
  waitBeforeMin: 0,
  attendees: ['me'],
  experience: true,
  fixed: false,
  ...over,
});
const walk = (id: string, dayId: string, min: number) =>
  ev(id, dayId, { kind: 'transit', mode: 'walk', durationMin: min, experience: false });

const events = [
  walk('w1', 'd1', 30),
  ev('a1', 'd1'),
  ev('a2', 'd1'),
  walk('w2', 'd2', 50),
  walk('w3', 'd2', 40),
  ev('b1', 'd2'),
  ev('b2', 'd2'),
  ev('b3', 'd2'),
  ev('other', 'd2', { attendees: ['someone-else'] }),
];

describe('post-trip preference suggestions (F08)', () => {
  it('proposes a calmer pace and a walking limit from skipped stops, with the evidence', () => {
    const s = suggestPreferenceUpdates({
      tripId: 't',
      travelerId: 'me',
      events,
      actuals: [
        { type: 'checkin', eventId: 'a1' },
        { type: 'checkin', eventId: 'a2' },
        { type: 'checkin', eventId: 'b1' },
        { type: 'skip', eventId: 'b2' },
        { type: 'skip', eventId: 'b3' },
        { type: 'skip', eventId: 'other' }, // not this traveler's stop: ignored
      ],
      current: { pace: 'balanced' },
    });
    const pace = s.find((x) => x.field === 'pace')!;
    expect(pace).toMatchObject({ value: 'relaxed', previous: 'balanced' });
    expect(pace.evidence).toEqual({ planned: 5, observed: 2, unit: 'stops' });
    const walkLimit = s.find((x) => x.field === 'maxWalkMinPerDay')!;
    expect(walkLimit.value).toBe(30);
    expect(walkLimit.reason).toContain('90+ min');
  });

  it('suggests daily slack from repeated lateness and nothing without evidence', () => {
    const s = suggestPreferenceUpdates({
      tripId: 't',
      travelerId: 'me',
      events,
      actuals: [
        { type: 'delay', eventId: 'a1', minutes: 30 },
        { type: 'delay', eventId: 'b1', minutes: 45 },
      ],
      current: {},
    });
    expect(s.map((x) => [x.field, x.value])).toEqual([['restMinPerDay', 45]]);
    expect(
      suggestPreferenceUpdates({
        tripId: 't',
        travelerId: 'me',
        events,
        actuals: [{ type: 'checkin', eventId: 'a1' }],
        current: {},
      }),
    ).toEqual([]);
  });

  it('never suggests a looser limit than the traveler already chose', () => {
    const s = suggestPreferenceUpdates({
      tripId: 't',
      travelerId: 'me',
      events,
      actuals: [
        { type: 'checkin', eventId: 'a1' },
        { type: 'checkin', eventId: 'b1' },
        { type: 'skip', eventId: 'b2' },
        { type: 'skip', eventId: 'b3' },
      ],
      current: { pace: 'relaxed', maxWalkMinPerDay: 20 },
    });
    expect(s).toEqual([]);
  });
});
