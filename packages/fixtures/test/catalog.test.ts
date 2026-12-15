import { describe, expect, it } from 'vitest';
import { generateAlternatives, type CatalogPoi, type DestinationCatalog } from '@roamtwice/domain';
import {
  CATALOG_ATTRIBUTION,
  CATALOG_GENERATED_AT,
  DESTINATION_CATALOGS,
  catalogFor,
} from '../src/catalog';

/** The destinations the catalog started with; their POI ids are referenced by saved plans. */
const ORIGINAL = [
  'jaipur',
  'rishikesh',
  'mussoorie',
  'kasol',
  'manali',
  'udaipur',
  'varanasi',
  'agra',
];
const KINDS: readonly CatalogPoi['kind'][] = [
  'attraction',
  'viewpoint',
  'food',
  'cafe',
  'market',
  'outdoor',
];
const DAYS = 3;
/** The packed style plans up to six sights a day and one lunch stop a day. */
const PACKED_SIGHTS_PER_DAY = 6;
/**
 * Kasol (Parvati valley) is a small village with little mapped in OpenStreetMap. Its entry is kept
 * as it was (saved plans reference its places), so it has a lower floor than everywhere else.
 */
const THIN: Readonly<Record<string, number>> = { kasol: 6 };

const isFood = (p: CatalogPoi) => p.kind === 'food' || p.kind === 'cafe';
const inside = (d: DestinationCatalog, [lng, lat]: readonly [number, number]) => {
  const [s, w, n, e] = d.bbox;
  return lat >= s && lat <= n && lng >= w && lng <= e;
};

describe('destination catalog (OpenStreetMap)', () => {
  it('carries OpenStreetMap attribution and a build date', () => {
    expect(CATALOG_ATTRIBUTION).toMatch(/OpenStreetMap contributors/);
    expect(CATALOG_ATTRIBUTION).toMatch(/ODbL/);
    expect(CATALOG_GENERATED_AT).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00Z$/);
  });

  it('covers about thirty destinations, including the original eight, with unique ids', () => {
    const ids = DESTINATION_CATALOGS.map((d) => d.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThanOrEqual(30);
    for (const id of ORIGINAL) expect(catalogFor(id), id).toBeDefined();
    const names = DESTINATION_CATALOGS.map((d) => d.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });

  describe.each(DESTINATION_CATALOGS.map((d) => [d.id, d] as const))('%s', (_id, d) => {
    it('has a valid zone, a stay area and everything inside its box', () => {
      expect(d.zone).toBe('Asia/Kolkata');
      expect(() => new Intl.DateTimeFormat('en-IN', { timeZone: d.zone })).not.toThrow();
      const [s, w, n, e] = d.bbox;
      expect(s).toBeLessThan(n);
      expect(w).toBeLessThan(e);
      expect(inside(d, d.center)).toBe(true);
      expect(inside(d, d.stay.lngLat)).toBe(true);
      expect(d.stay.name).toMatch(/\(stay area\)$/);
      for (const p of d.pois) expect(inside(d, p.lngLat), `${p.id} ${p.name}`).toBe(true);
    });

    it('lists named OpenStreetMap places with unique ids and no invented fields', () => {
      const ids = d.pois.map((p) => p.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(d.pois.length).toBeLessThanOrEqual(35);
      for (const p of d.pois) {
        expect(p.id).toBe(`osm-${p.osm.replace('/', '-')}`);
        expect(p.osm).toMatch(/^(node|way|relation)\/\d+$/);
        expect(p.name.trim()).not.toBe('');
        expect(KINDS).toContain(p.kind);
        expect(p.category.trim()).not.toBe('');
        expect(p.tags.length).toBeGreaterThan(0);
        if (p.wikidata !== null) expect(p.wikidata).toMatch(/^Q\d+$/);
        if (p.openingHours !== null) expect(p.openingHours.trim()).not.toBe('');
        // Only the OSM-derived fields: no visit lengths, prices or ratings.
        expect(Object.keys(p).sort()).toEqual(
          [
            'category',
            'id',
            'kind',
            'lngLat',
            'name',
            'openingHours',
            'osm',
            'tags',
            'wikidata',
          ].sort(),
        );
      }
    });

    it(`has enough sights and food places for a ${DAYS}-day packed plan`, () => {
      const sights = d.pois.filter((p) => !isFood(p));
      const food = d.pois.filter(isFood);
      expect(sights.length).toBeGreaterThanOrEqual(THIN[d.id] ?? PACKED_SIGHTS_PER_DAY * DAYS);
      expect(food.length).toBeGreaterThanOrEqual(DAYS);
    });

    it(`generates four ${DAYS}-day alternatives with no hard issues and no invented prices`, () => {
      const alts = generateAlternatives({
        catalog: d,
        attribution: CATALOG_ATTRIBUTION,
        startDate: '2027-03-05',
        days: DAYS,
        currency: 'INR',
        travelers: [
          { id: 'me', name: 'Asha' },
          { id: 'friend', name: 'Kiran' },
        ],
        interests: [],
      });
      expect(alts.map((a) => a.style)).toEqual(['balanced', 'relaxed', 'packed', 'budget']);
      for (const a of alts) {
        expect(
          a.evaluation.issues.filter((i) => i.severity === 'hard').map((i) => i.ruleId),
          a.style,
        ).toEqual([]);
        expect(a.metrics.hardIssues).toBe(0);
        expect(a.plan.days).toHaveLength(DAYS);
        expect(a.metrics.stops).toBeGreaterThan(0);
        expect(a.plan.charges.every((c) => c.amount === null)).toBe(true);
      }
    });
  });
});
