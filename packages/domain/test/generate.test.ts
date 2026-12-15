import { describe, expect, it } from 'vitest';
import {
  explainAlternative,
  generateAlternatives,
  parseOsmHours,
  toInstant,
  type CatalogPoi,
  type DestinationCatalog,
  type JourneyOption,
} from '../src';

const poi = (
  id: string,
  kind: CatalogPoi['kind'],
  category: string,
  lng: number,
  lat: number,
  tags: string[],
  hours: string | null = null,
): CatalogPoi => ({
  id,
  osm: `node/${id}`,
  name: `Place ${id}`,
  kind,
  category,
  lngLat: [lng, lat],
  tags,
  wikidata: id.endsWith('1') ? 'Q1' : null,
  openingHours: hours,
});

// A small synthetic catalog around one town centre (coordinates are illustrative).
const catalog: DestinationCatalog = {
  id: 'testtown',
  name: 'Testtown',
  zone: 'Asia/Kolkata',
  center: [78.3, 30.1],
  bbox: [30.05, 78.25, 30.15, 78.35],
  stay: { name: 'Central Testtown (stay area)', lngLat: [78.3, 30.1] },
  pois: [
    poi('a1', 'attraction', 'temple', 78.301, 30.101, ['culture', 'peaceful'], '06:00-20:00'),
    poi('a2', 'attraction', 'museum', 78.305, 30.104, ['culture'], 'Tu-Su 10:00-17:00'),
    poi('a3', 'viewpoint', 'viewpoint', 78.31, 30.11, ['mountains', 'nature', 'peaceful']),
    poi('a4', 'outdoor', 'waterfall', 78.32, 30.12, ['nature', 'adventure']),
    poi('a5', 'outdoor', 'park', 78.298, 30.097, ['nature', 'peaceful']),
    poi('a6', 'market', 'market', 78.302, 30.099, ['shopping']),
    poi('a7', 'attraction', 'fort', 78.29, 30.09, ['culture']),
    poi('a8', 'viewpoint', 'peak', 78.33, 30.13, ['mountains', 'adventure']),
    poi('a9', 'attraction', 'monument', 78.296, 30.103, ['culture']),
    poi('b1', 'outdoor', 'garden', 78.306, 30.095, ['nature']),
    poi('b2', 'attraction', 'archaeological_site', 78.285, 30.105, ['culture']),
    poi('b3', 'viewpoint', 'viewpoint', 78.315, 30.09, ['mountains']),
    poi('f1', 'food', 'restaurant', 78.3015, 30.1015, ['food']),
    poi('f2', 'cafe', 'cafe', 78.309, 30.108, ['food']),
  ],
};
const base = {
  catalog,
  attribution: '© OpenStreetMap contributors (test)',
  startDate: '2027-03-05',
  days: 3,
  currency: 'INR',
  travelers: [
    { id: 'me', name: 'Asha' },
    { id: 'friend', name: 'Kiran' },
  ],
  interests: ['mountains', 'peaceful'],
};

describe('deterministic itinerary generation (F01)', () => {
  it('a traveler daily free-time preference keeps a rest stop and passes the rest rule', () => {
    const [plain] = generateAlternatives(base, ['balanced']);
    const [rested] = generateAlternatives(
      { ...base, travelers: [{ id: 'me', name: 'Asha', restMinPerDay: 90 }, base.travelers[1]!] },
      ['balanced'],
    );
    const rests = rested!.plan.events.filter((e) => e.kind === 'rest');
    expect(plain!.plan.events.some((e) => e.kind === 'rest')).toBe(false);
    expect(rests.length).toBeGreaterThan(0);
    expect(rests.every((e) => e.durationMin === 90)).toBe(true);
    expect(rests[0]!.provenance.note).toMatch(/traveler profile/);
    expect(rested!.plan.travelers[0]!.restMinPerDay).toBe(90);
    expect(rested!.evaluation.issues.some((i) => i.ruleId === 'R-PREF-REST')).toBe(false);
    expect(rested!.metrics.stops).toBeLessThanOrEqual(plain!.metrics.stops);
  });

  it('offers four distinct, validated alternatives without inventing prices', () => {
    const alts = generateAlternatives(base);
    expect(alts.map((a) => a.style)).toEqual(['balanced', 'relaxed', 'packed', 'budget']);
    for (const a of alts) {
      expect(a.metrics.hardIssues).toBe(0);
      expect(a.plan.days).toHaveLength(3);
      // No price is made up: every activity, meal and the stay are unknown until quoted.
      expect(a.plan.charges.every((c) => c.amount === null)).toBe(true);
      expect(a.plan.charges.every((c) => c.provenance.label === 'unknown')).toBe(true);
      // Real places keep their OpenStreetMap provenance; travel times are labelled estimates.
      for (const e of a.plan.events.filter((x) => x.kind === 'activity'))
        expect(e.provenance.source).toMatch(/OpenStreetMap/);
      for (const e of a.plan.events.filter((x) => x.kind === 'transit'))
        expect(e.provenance.label).toBe('estimated');
    }
    const [balanced, relaxed, packed, budget] = alts;
    expect(relaxed!.metrics.stops).toBeLessThan(packed!.metrics.stops);
    expect(budget!.plan.events.some((e) => e.mode === 'auto' || e.mode === 'walk')).toBe(true);
    expect(budget!.plan.events.some((e) => e.mode === 'cab')).toBe(false);
    // Later alternatives are nudged towards different places.
    expect(explainAlternative(packed!, balanced!).join(' ')).toMatch(/not in the balanced plan/);
    // Deterministic: same input, same plan.
    expect(generateAlternatives(base)[0]!.plan).toEqual(balanced!.plan);
  });

  it('builds the group around fixed arrivals and departures', () => {
    const at = (date: string, time: string) => toInstant({ date, time, zone: 'Asia/Kolkata' });
    const leg = (dd: string, dt: string, ad: string, atm: string, from: string, to: string) => ({
      mode: 'train' as const,
      fromName: from,
      toName: to,
      depart: at(dd, dt),
      arrive: at(ad, atm),
      costMinor: 65000,
      provenance: { label: 'estimated' as const, source: 'test' },
    });
    const out: JourneyOption = {
      id: 'o',
      travelerId: 'friend',
      direction: 'out',
      legs: [leg('2027-03-05', '06:00', '2027-03-05', '11:00', 'Delhi', 'Testtown')],
    };
    const back: JourneyOption = {
      id: 'b',
      travelerId: 'friend',
      direction: 'back',
      legs: [leg('2027-03-07', '17:00', '2027-03-07', '22:00', 'Testtown', 'Delhi')],
    };
    const [g] = generateAlternatives(
      {
        ...base,
        travelers: [
          { id: 'me', name: 'Asha' },
          {
            id: 'friend',
            name: 'Kiran',
            origin: { name: 'Delhi', lngLat: [77.21, 28.61] },
            out,
            back,
          },
        ],
      },
      ['balanced'],
    );
    const arrive = g!.plan.events.find((e) => e.id === 'arrive-friend')!;
    expect(arrive).toMatchObject({ fixedStart: '06:00', durationMin: 300, dayId: 'day-1' });
    expect(g!.plan.events.find((e) => e.id === 'meet-at-stay')!.after).toEqual(['arrive-friend']);
    const depart = g!.plan.events.find((e) => e.id === 'depart-friend')!;
    expect(depart).toMatchObject({ fixedStart: '17:00', dayId: 'day-3', bufferBeforeMin: 30 });
    // Known journey fares are carried with their estimate label; nothing else is priced.
    const fares = g!.plan.charges.filter((c) => c.amount !== null);
    expect(fares.map((c) => c.amount!.amountMinor)).toEqual([65000, 65000]);
    expect(g!.metrics.hardIssues).toBe(0);
  });

  it('parses the simple OpenStreetMap opening-hours subset and refuses the rest', () => {
    const p = { label: 'estimated' as const, source: 'osm' };
    expect(parseOsmHours('Tu-Su 10:00-17:00', p)!.rules).toEqual([
      { days: [2, 3, 4, 5, 6, 7], open: '10:00', close: '17:00' },
    ]);
    expect(parseOsmHours('24/7', p)).toBeUndefined();
    expect(parseOsmHours('sunrise-sunset', p)).toBeNull();
    expect(parseOsmHours('Mo-Su 09:00-13:00,14:00-18:00; We off', p)!.rules[0]!.days).not.toContain(
      3,
    );
  });
});
