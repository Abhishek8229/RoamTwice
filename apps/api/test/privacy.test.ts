import { describe, expect, it } from 'vitest';
import { applyCommands, evaluate, redactIssues, type PlanDocument } from '@roamtwice/domain';
import { JAIPUR_PLAN } from '@roamtwice/fixtures';
import { evaluateFor } from '../src/services/evaluation';
import {
  CEILING_STEP_MINOR,
  privateInputsFor,
  privatePlaceOwner,
  sanitizeDocFor,
} from '../src/services/privacy';
import { guardPrivateChanges } from '../src/services/revisions';

const doc = JAIPUR_PLAN as PlanDocument;
const km = (a: readonly number[], b: readonly number[]) =>
  Math.hypot((a[0]! - b[0]!) * 111 * Math.cos((a[1]! * Math.PI) / 180), (a[1]! - b[1]!) * 111);

describe('private ceilings (F04: minimise inference through repeated queries)', () => {
  it("compares other travelers' ceilings at ₹1,000 resolution and the viewer's own exactly", () => {
    const victim = 'guest-4';
    const cost = evaluate(doc, { budgets: {} }).travelers[victim]!.costMinor;
    // A ceiling a few rupees above the cost: exactly within budget.
    const exact = Math.ceil((cost + 500) / CEILING_STEP_MINOR) * CEILING_STEP_MINOR - 100;
    const priv = { budgets: { [victim]: { amountMinor: exact, currency: 'INR' } } };
    const over = (viewer: string) =>
      evaluateFor(doc, priv, viewer).issues.some((i) => i.ruleId === 'R-BUDGET-CEILING');
    expect(over(victim)).toBe(false);
    // Rounded down to the step below, it reads as exceeded to everyone else.
    expect(exact % CEILING_STEP_MINOR).not.toBe(0);
    const coarse = privateInputsFor(priv, 'guest-1').budgets[victim]!.amountMinor;
    expect(coarse % CEILING_STEP_MINOR).toBe(0);
    expect(coarse).toBeLessThanOrEqual(exact);
    // Any two ceilings in the same step give every other viewer identical results.
    const other = { budgets: { [victim]: { amountMinor: coarse + 1, currency: 'INR' } } };
    expect(JSON.stringify(evaluateFor(doc, other, 'guest-1'))).toBe(
      JSON.stringify(
        evaluateFor(
          doc,
          {
            budgets: {
              [victim]: { amountMinor: coarse + CEILING_STEP_MINOR - 1, currency: 'INR' },
            },
          },
          'guest-1',
        ),
      ),
    );
  });

  it('redacted issues do not depend on which traveler they concern', () => {
    const tiny = (id: string) => ({
      budgets: {
        [id]: { amountMinor: 100, currency: 'INR' },
        'guest-3': { amountMinor: 100, currency: 'INR' },
      },
    });
    const view = (target: string) =>
      redactIssues(evaluate(doc, tiny(target)).issues, 'guest-3').filter((i) => i.private);
    const a = view('guest-1');
    const b = view('guest-5');
    expect(a.map((i) => i.id)).toEqual(b.map((i) => i.id));
    expect(
      a.find((i) => i.ruleId === 'R-BUDGET-CEILING' && i.id.endsWith(':redacted')),
    ).toBeDefined();
  });
});

describe('private places (homes and starting points)', () => {
  const home = doc.places.find((p) => p.id === 'origin-jaipur')!;

  it("route geometry never comes within 2 km of someone else's home", () => {
    const shown = sanitizeDocFor(doc, 'guest-1');
    for (const r of shown.routes)
      for (const pt of r.coordinates) expect(km(pt, home.lngLat)).toBeGreaterThan(1.99);
    // The owner still sees the exact route.
    const own = sanitizeDocFor(doc, privatePlaceOwner(doc, home.id));
    expect(JSON.stringify(own.routes)).toBe(JSON.stringify(doc.routes));
  });

  it('a traveler later pointed at the owner’s home does not count as its owner', () => {
    const joined = applyCommands(doc, [
      {
        type: 'traveler.add',
        traveler: { id: 't-late', name: 'Late', originPlaceId: home.id, color: '#fff' },
      },
    ]);
    expect(privatePlaceOwner(joined, home.id)).toBe('guest-5');
    const seen = sanitizeDocFor(joined, 't-late').places.find((p) => p.id === home.id)!;
    expect(seen.name).toBe('Home area (private)');
    expect(seen.lngLat).not.toEqual(home.lngLat);
  });

  it('blocks adopting, editing or publishing a private place you do not own, on any write path', () => {
    const orphaned = applyCommands(doc, [{ type: 'traveler.remove', travelerId: 'guest-5' }]);
    const adopt = applyCommands(orphaned, [
      { type: 'traveler.update', travelerId: 'guest-1', patch: { originPlaceId: home.id } },
    ]);
    expect(() => guardPrivateChanges(orphaned, adopt, 'guest-1')).toThrow(/belongs to another/);
    const flip = applyCommands(doc, [
      { type: 'place.update', placeId: home.id, patch: { private: false } },
    ]);
    expect(() => guardPrivateChanges(doc, flip, 'guest-1')).toThrow(/private place/);
    expect(() => guardPrivateChanges(doc, flip, 'guest-5')).not.toThrow();
    // Removing a traveler together with their home is allowed; removing only the home is not.
    expect(() => guardPrivateChanges(doc, orphaned, 'guest-1')).not.toThrow();
    const dropped = { ...doc, places: doc.places.filter((p) => p.id !== home.id) };
    expect(() => guardPrivateChanges(doc, dropped, 'guest-1')).toThrow(/private place/);
  });
});
