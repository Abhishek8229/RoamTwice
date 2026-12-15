import { describe, expect, it } from 'vitest';
import {
  evaluate,
  major,
  redactIssues,
  type PlanDocument,
  type PlanEvent,
  type Charge,
} from '../src';

const p = { label: 'simulated' as const, source: 'test' };
const Z = 'Asia/Kolkata';

function plan(
  events: PlanEvent[],
  charges: Charge[] = [],
  extra: Partial<PlanDocument> = {},
): PlanDocument {
  return {
    schemaVersion: 1,
    id: 't',
    title: 't',
    currency: 'INR',
    zone: Z,
    sample: true,
    travelers: [
      { id: 'a', name: 'A', originPlaceId: 'x', color: '#000' },
      { id: 'b', name: 'B', originPlaceId: 'x', color: '#000' },
    ],
    places: [
      { id: 'x', name: 'X', kind: 'city', lngLat: [0, 0], zone: Z, provenance: p },
      {
        id: 'museum',
        name: 'City Museum',
        kind: 'attraction',
        lngLat: [0, 0],
        zone: Z,
        provenance: p,
        hours: {
          rules: [
            { open: '10:00', close: '17:00', lastEntry: '16:30' },
            { open: '18:00', close: '25:30', lastEntry: '24:30' },
          ],
          exceptions: [{ date: '2027-02-15', closed: true }],
          provenance: p,
        },
      },
    ],
    days: [{ id: 'd1', date: '2027-02-14', label: 'Sun', startTime: '09:00' }],
    events,
    charges,
    levers: [],
    routes: [],
    ...extra,
  };
}

const e = (x: Partial<PlanEvent> & Pick<PlanEvent, 'id'>): PlanEvent => ({
  dayId: 'd1',
  kind: 'activity',
  title: x.id,
  attendees: ['a', 'b'],
  after: [],
  durationMin: 60,
  provenance: p,
  ...x,
});

describe('feasibility rules (F06)', () => {
  it('late museum arrival → R-TIME-LAST-ENTRY with required vs available and a jump action', () => {
    const r = evaluate(
      plan([
        e({ id: 'walk', kind: 'transit', mode: 'walk', durationMin: 450 }),
        e({ id: 'visit', placeId: 'museum', after: ['walk'], durationMin: 30 }),
      ]),
      { budgets: {} },
    );
    // walk ends 16:30 → entry at 16:30 is allowed (last entry inclusive)
    expect(r.feasible).toBe(true);
    const late = evaluate(
      plan([
        e({ id: 'walk', kind: 'transit', mode: 'walk', durationMin: 460 }),
        e({ id: 'visit', placeId: 'museum', after: ['walk'], durationMin: 30 }),
      ]),
      { budgets: {} },
    );
    // 16:40 is after last entry of the first window; the evening window opens at 18:00 so the visit waits.
    const v = late.events.find((x) => x.id === 'visit')!;
    expect(v.waitBeforeMin).toBe(80);
    const veryLate = evaluate(
      plan([
        e({ id: 'walk', kind: 'transit', mode: 'walk', durationMin: 940 }),
        e({ id: 'visit', placeId: 'museum', after: ['walk'], durationMin: 30 }),
      ]),
      { budgets: {} },
    );
    const issue = veryLate.issues.find((i) => i.ruleId === 'R-TIME-LAST-ENTRY')!;
    expect(issue.severity).toBe('hard');
    expect(issue.actions).toContainEqual({ kind: 'jump', eventId: 'visit' });
  });

  it('after-midnight closing window (midnight crossing) is honoured', () => {
    const r = evaluate(
      plan([
        e({ id: 'walk', kind: 'transit', mode: 'walk', durationMin: 900 }),
        e({ id: 'visit', placeId: 'museum', after: ['walk'], durationMin: 60 }),
      ]),
      { budgets: {} },
    );
    // walk ends 00:00 next day; evening window lasts until 01:30 with last entry 00:30.
    expect(r.feasible).toBe(true);
  });

  it('closure exception → R-PLACE-CLOSED', () => {
    const r = evaluate(
      plan([e({ id: 'visit', placeId: 'museum' })], [], {
        days: [{ id: 'd1', date: '2027-02-15', label: 'Mon', startTime: '11:00' }],
      }),
      { budgets: {} },
    );
    expect(r.issues.map((i) => i.ruleId)).toContain('R-PLACE-CLOSED');
  });

  it('impossible transfer → R-CONN-MISSED; a departed train is not slid later', () => {
    const r = evaluate(
      plan([
        e({ id: 'lunch', durationMin: 120 }),
        e({
          id: 'train',
          kind: 'transit',
          mode: 'train',
          after: ['lunch'],
          fixedStart: '10:30',
          bufferBeforeMin: 20,
          durationMin: 200,
        }),
      ]),
      { budgets: {} },
    );
    const t = r.events.find((x) => x.id === 'train')!;
    expect(t.status).toBe('missed');
    expect(new Date(t.start).toISOString()).toBe('2027-02-14T05:00:00.000Z');
    expect(r.issues[0]!.ruleId).toBe('R-CONN-MISSED');
  });

  it('insufficient beds → R-CAP-BEDS', () => {
    const r = evaluate(
      plan(
        [e({ id: 'x' })],
        [
          {
            id: 'stay',
            title: 'Tiny room',
            category: 'stay',
            amount: major(2000),
            basis: 'shared_equal',
            capacity: 1,
            beneficiaries: ['a', 'b'],
            paidAt: 'before_trip',
            status: 'quote',
            provenance: p,
          },
        ],
      ),
      { budgets: {} },
    );
    const i = r.issues.find((x) => x.ruleId === 'R-CAP-BEDS')!;
    expect(i).toMatchObject({ severity: 'hard', required: 2, available: 1, unit: 'beds' });
  });

  it('incomplete fare → evidence issue, known subtotal kept, plan not labelled complete', () => {
    const r = evaluate(
      plan(
        [e({ id: 'x' })],
        [
          {
            id: 'known',
            title: 'Known',
            category: 'food',
            amount: major(300),
            basis: 'per_person',
            beneficiaries: ['a', 'b'],
            paidAt: 'event',
            eventId: 'x',
            status: 'estimate',
            provenance: p,
          },
          {
            id: 'fare',
            title: 'Bus fare',
            category: 'transport',
            amount: null,
            basis: 'per_person',
            beneficiaries: ['a', 'b'],
            paidAt: 'event',
            eventId: 'x',
            status: 'estimate',
            provenance: { label: 'unknown', source: 'none' },
          },
        ],
      ),
      { budgets: { a: major(1000) } },
    );
    expect(r.feasible).toBe(true);
    expect(r.complete).toBe(false);
    expect(r.travelers.a!.costMinor).toBe(30000);
    expect(r.travelers.a!.costKnown).toBe(false);
    expect(r.issues.map((i) => i.ruleId)).toEqual(
      expect.arrayContaining(['R-EVID-FARE-UNKNOWN', 'R-EVID-BUDGET-UNCONFIRMED']),
    );
  });

  it('unknown leg duration never becomes a zero-minute certainty', () => {
    const r = evaluate(
      plan([
        e({ id: 'leg', kind: 'transit', mode: 'bus', durationMin: null }),
        e({ id: 'next', after: ['leg'] }),
      ]),
      { budgets: {} },
    );
    expect(r.events.find((x) => x.id === 'next')!.uncertain).toBe(true);
    expect(r.complete).toBe(false);
  });

  it('cycles are detected before propagation', () => {
    const r = evaluate(plan([e({ id: 'a1', after: ['a2'] }), e({ id: 'a2', after: ['a1'] })]), {
      budgets: {},
    });
    expect(r.issues[0]!.ruleId).toBe('R-GRAPH-CYCLE');
  });

  it('overnight bus restriction and sitting limits are reported (F08)', () => {
    const doc = plan(
      [e({ id: 'bus', kind: 'transit', mode: 'bus', durationMin: 600, notBefore: '21:00' })],
      [],
      {
        travelers: [
          {
            id: 'a',
            name: 'A',
            originPlaceId: 'x',
            color: '#000',
            avoidOvernight: ['bus'],
            avoidOvernightHard: true,
            maxContinuousSittingMin: 180,
          },
          { id: 'b', name: 'B', originPlaceId: 'x', color: '#000' },
        ],
      },
    );
    const r = evaluate(doc, { budgets: {} });
    expect(r.issues.find((i) => i.ruleId === 'R-PREF-OVERNIGHT')).toMatchObject({
      severity: 'hard',
      travelerId: 'a',
    });
    expect(r.issues.find((i) => i.ruleId === 'R-PREF-SITTING')).toMatchObject({
      travelerId: 'a',
      available: 600,
    });
  });

  it('private budget issues are redacted for other viewers', () => {
    const r = evaluate(
      plan(
        [e({ id: 'x' })],
        [
          {
            id: 'c',
            title: 'C',
            category: 'food',
            amount: major(5000),
            basis: 'per_person',
            beneficiaries: ['a', 'b'],
            paidAt: 'event',
            eventId: 'x',
            status: 'estimate',
            provenance: p,
          },
        ],
      ),
      { budgets: { a: major(4321) } },
    );
    const forB = redactIssues(r.issues, 'b');
    const json = JSON.stringify(forB);
    expect(json).not.toContain('432100');
    expect(json).not.toContain('4,321');
    expect(json).not.toContain('"travelerId":"a"');
    const forA = redactIssues(r.issues, 'a');
    expect(forA[0]!.required).toBe(432100);
  });

  it('evidence: a stop pointing at a missing route and an expired price are flagged', () => {
    const missing = evaluate(
      plan([e({ id: 'ride', kind: 'transit', mode: 'cab', routeId: 'gone' })]),
      { budgets: {} },
    );
    const route = missing.issues.find((i) => i.ruleId === 'R-EVID-ROUTE-UNKNOWN');
    expect(route).toMatchObject({ severity: 'evidence', eventIds: ['ride'] });
    expect(missing.complete).toBe(false);

    const quoted: Charge = {
      id: 'tea',
      title: 'Tea',
      category: 'food',
      amount: major(100),
      basis: 'per_person',
      beneficiaries: ['a', 'b'],
      paidAt: 'event',
      eventId: 'x',
      status: 'quote',
      provenance: {
        label: 'provider_reported',
        source: 'Cafe menu',
        retrievedAt: '2027-02-01T00:00:00.000Z',
        maxAgeHours: 24,
      },
    };
    const doc = plan([e({ id: 'x' })], [quoted]);
    // Without a wall-clock instant the engine never reports staleness (pure and reproducible).
    const pure = evaluate(doc, { budgets: {} });
    expect(pure.issues.some((i) => i.ruleId === 'R-EVID-STALE')).toBe(false);
    const fresh = evaluate(doc, { budgets: {} }, { asOf: Date.parse('2027-02-01T12:00:00Z') });
    expect(fresh.issues.some((i) => i.ruleId === 'R-EVID-STALE')).toBe(false);
    const old = evaluate(doc, { budgets: {} }, { asOf: Date.parse('2027-02-03T00:00:00Z') });
    const stale = old.issues.find((i) => i.ruleId === 'R-EVID-STALE');
    expect(stale).toMatchObject({
      severity: 'evidence',
      eventIds: ['x'],
      required: 1440,
      available: 2880,
    });
    expect(stale!.message).toMatch(/price of “Tea” was retrieved 48 h ago from Cafe menu/);
  });

  it('meal breaks: more than six hours of stops without a meal is a soft issue', () => {
    const long = [
      e({ id: 's1', durationMin: 180 }),
      e({ id: 's2', after: ['s1'], durationMin: 200 }),
    ];
    const r = evaluate(plan(long), { budgets: {} });
    const meal = r.issues.filter((i) => i.ruleId === 'R-PREF-MEAL');
    expect(meal).toHaveLength(2); // once per traveler
    expect(meal[0]).toMatchObject({ severity: 'soft', required: 360, available: 380 });
    expect(meal[0]!.message).toMatch(/6 h 20 min without a meal break/);
    const withLunch = evaluate(
      plan([
        e({ id: 's1', durationMin: 180 }),
        e({ id: 'lunch', kind: 'meal', after: ['s1'], durationMin: 45 }),
        e({ id: 's2', after: ['lunch'], durationMin: 200 }),
      ]),
      { budgets: {} },
    );
    expect(withLunch.issues.some((i) => i.ruleId === 'R-PREF-MEAL')).toBe(false);
  });

  it('a daily rest preference flags days without enough free time and counts rest stops', () => {
    const travelers = [
      { id: 'a', name: 'A', originPlaceId: 'x', color: '#000', restMinPerDay: 60 },
      { id: 'b', name: 'B', originPlaceId: 'x', color: '#000' },
    ];
    const busy = evaluate(
      plan([e({ id: 's1' }), e({ id: 's2', after: ['s1'] })], [], { travelers }),
      { budgets: {} },
    );
    const rest = busy.issues.filter((i) => i.ruleId === 'R-PREF-REST');
    expect(rest).toHaveLength(1);
    expect(rest[0]).toMatchObject({ travelerId: 'a', required: 60, available: 0 });
    const calm = evaluate(
      plan(
        [
          e({ id: 's1' }),
          e({ id: 'nap', kind: 'rest', after: ['s1'], durationMin: 60 }),
          e({ id: 's2', after: ['nap'] }),
        ],
        [],
        { travelers },
      ),
      { budgets: {} },
    );
    expect(calm.issues.some((i) => i.ruleId === 'R-PREF-REST')).toBe(false);
  });
});
