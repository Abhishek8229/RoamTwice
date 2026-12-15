import { describe, expect, it } from 'vitest';
import {
  OBJECTIVES,
  assessDiscovery,
  interpretPrompt,
  pickSurprise,
  rankDestinations,
  resolveTimeWindow,
  type GroupTraveler,
} from '@roamtwice/domain';
import {
  DISCOVERY_CANDIDATES,
  DISCOVERY_WEEK,
  discoveryParty,
  GROUP_CANDIDATES,
  GROUP_INTERESTS,
  GROUP_TRAVELERS,
  GROUP_ZONE,
} from '../src';

/** The same pipeline the discover route runs: parse, build the party, apply the window, rank, assess. */
function discover(prompt: string) {
  const i = interpretPrompt(prompt);
  const party = discoveryParty(i.origins.map((o) => o.value));
  const window = i.timeWindow
    ? resolveTimeWindow(i.timeWindow.value, DISCOVERY_WEEK.start, GROUP_ZONE)
    : null;
  const travelers: GroupTraveler[] = window
    ? party.travelers.map((t) => ({
        ...t,
        earliestDepart: window.start,
        returnDeadline: window.end,
      }))
    : party.travelers;
  const budget = i.budgetPerPerson?.value.amountMinor ?? null;
  const ranked = rankDestinations(
    {
      travelers,
      interests: [],
      objective: 'most_shared_time',
      zone: GROUP_ZONE,
      budgets: budget ? Object.fromEntries(travelers.map((t) => [t.id, budget])) : undefined,
    },
    party.candidates,
  );
  const d = assessDiscovery(ranked, party.candidates, {
    zone: GROUP_ZONE,
    travelers,
    budgetPerPersonMinor: budget,
    window,
  });
  const a = (id: string) => d.assessments.find((x) => x.candidateId === id)!;
  return { i, party, travelers, window, ranked, d, a };
}

describe('discovery dataset (F01 sample corridors)', () => {
  it('leaves the reference group comparison unchanged for every objective', () => {
    const withoutAgra = DISCOVERY_CANDIDATES.filter((c) => c.id !== 'agra');
    for (const objective of OBJECTIVES) {
      const req = {
        travelers: GROUP_TRAVELERS,
        interests: GROUP_INTERESTS,
        objective,
        zone: GROUP_ZONE,
      };
      expect(rankDestinations(req, withoutAgra)).toEqual(rankDestinations(req, GROUP_CANDIDATES));
    }
    // Agra has journeys from Delhi only, so the group sees it as unreachable, not as a guess.
    const agra = rankDestinations(
      {
        travelers: GROUP_TRAVELERS,
        interests: [],
        objective: 'most_shared_time',
        zone: GROUP_ZONE,
      },
      DISCOVERY_CANDIDATES,
    ).find((r) => r.candidateId === 'agra')!;
    expect(agra.feasible).toBe(false);
    expect(agra.blockers.map((b) => [b.travelerId, b.code])).toEqual([
      ['friend-4', 'no_route'],
      ['friend-5', 'no_route'],
    ]);
  });

  it('adds no new prices: weekend legs reuse corridor fares and Agra costs stay unknown', () => {
    const known = new Set(
      GROUP_CANDIDATES.flatMap((c) => c.options.flatMap((o) => o.legs.map((l) => l.costMinor))),
    );
    const groupIds = new Set(GROUP_CANDIDATES.flatMap((c) => c.options.map((o) => o.id)));
    const added = DISCOVERY_CANDIDATES.flatMap((c) => c.options).filter((o) => !groupIds.has(o.id));
    expect(added.length).toBeGreaterThan(0);
    for (const o of added)
      for (const l of o.legs) {
        if (o.id.startsWith('ag-')) expect(l.costMinor).toBeNull();
        else expect(known.has(l.costMinor)).toBe(true);
        expect(l.provenance.label).toBe('estimated');
      }
    const agra = DISCOVERY_CANDIDATES.find((c) => c.id === 'agra')!;
    expect(agra.localCostPerPersonMinor).toBeNull();
    expect(agra.weatherConfidence).toBe('unknown');
  });

  it('builds parties from origins and keeps the named reference group', () => {
    expect(
      discoveryParty([
        { city: 'Delhi', count: 3 },
        { city: 'Lucknow', count: 1 },
        { city: 'Jaipur', count: 1 },
      ]).travelers,
    ).toBe(GROUP_TRAVELERS);
    const solo = discoveryParty([{ city: 'Delhi', count: 1 }]);
    expect(solo.canonical).toBe(false);
    expect(solo.travelers.map((t) => t.name)).toEqual(['You (Delhi)']);
    expect(solo.travelers[0]!.avoidOvernight).toBeUndefined();
    for (const c of solo.candidates)
      expect(new Set(c.options.map((o) => o.travelerId))).toEqual(new Set(['friend-1']));
    const four = discoveryParty([{ city: 'Delhi', count: 4 }]);
    expect(four.travelers.map((t) => t.id)).toEqual([
      'friend-1',
      'friend-2',
      'friend-3',
      'delhi-4',
    ]);
    const rk = four.candidates.find((c) => c.id === 'rishikesh')!;
    const legsOf = (id: string) =>
      rk.options.filter((o) => o.travelerId === id).map((o) => [o.direction, o.legs]);
    expect(legsOf('delhi-4')).toEqual(legsOf('friend-1'));
    expect(new Set(rk.options.map((o) => o.id)).size).toBe(rk.options.length);
  });
});

describe('reverse budgeting through the sample corridors', () => {
  const { d, a, ranked } = discover(
    'Two friends from Delhi, we have ₹5,000 each. Where can we go?',
  );

  it('ranks only confirmed fits first and never calls unknown costs a fit', () => {
    expect(d.order).toEqual(['rishikesh', 'agra', 'mussoorie', 'kasol']);
    expect(a('rishikesh')).toMatchObject({ budget: 'fits', passes: true, position: 1 });
    expect(a('rishikesh').budgetNote).toBe('Fits ₹5,000 each: ₹4,420 per person door to door');
    expect(a('agra')).toMatchObject({ budget: 'unknown', passes: false, position: null });
    expect(a('agra').budgetNote).toBe(
      'Can’t confirm it fits ₹5,000 each; not in the data: train fare New Delhi → Agra Cantt, train fare Agra Cantt → New Delhi and stay, food and activities',
    );
    expect(a('agra').missing).toContain('stay, food and activities');
    expect(a('agra').knownMaxPerPersonMinor).toBe(0);
    expect(a('mussoorie')).toMatchObject({ budget: 'over', overByMinor: 2100_00 });
    expect(a('mussoorie').fix).toBe('Fits with a budget of ₹7,100 each');
    expect(a('kasol')).toMatchObject({ budget: 'over', overByMinor: 1000_00 });
  });

  it('agrees with the ranking’s own budget check wherever costs are known', () => {
    for (const r of ranked.filter((x) => x.feasible)) {
      const fit = a(r.candidateId).budget;
      if (r.fitsAllBudgets === true) expect(fit).toBe('fits');
      if (r.fitsAllBudgets === false) expect(fit).toBe('over');
      if (r.fitsAllBudgets === null) expect(fit).not.toBe('fits');
    }
  });

  it('a surprise only ever returns the destination that fits', () => {
    for (let seed = 1; seed <= 200; seed++) expect(pickSurprise(d, seed).pickId).toBe('rishikesh');
    const s = pickSurprise(d, 42);
    expect(s.reason).toMatch(/only destination that passes every rule/);
    expect(s.excluded.find((x) => x.candidateId === 'agra')?.reason).toMatch(/Can’t confirm/);
  });
});

describe('fixed available time through the sample corridors', () => {
  const { d, a, window } = discover(
    'From Delhi, I have Saturday 9am to Sunday 8pm. Where can I go?',
  );

  it('keeps only journeys inside the window and shows the usable time at each', () => {
    expect(window).toMatchObject({ startDate: '2027-02-13', endDate: '2027-02-14', minutes: 2100 });
    expect(d.assessments.filter((x) => x.passes).map((x) => x.candidateId)).toEqual([
      'agra',
      'rishikesh',
    ]);
    expect(a('rishikesh').usableMin).toBe(16 * 60 + 15);
    expect(a('rishikesh').windowNote).toBe(
      '16 h 15 min at Rishikesh of your 35 h window; up to 12 h 45 min travelling',
    );
    expect(a('agra').usableMin).toBe(28 * 60 + 10);
    // Unknown costs do not block a search that has no budget, but they stay visible.
    expect(a('agra').missing.length).toBeGreaterThan(0);
    expect(a('mussoorie').blockers).toEqual(['You (Delhi) cannot get back before their deadline']);
    expect(a('mussoorie').fix).toMatch(/^Works if you can be back by Sun, 22:45/);
    expect(a('kasol').blockers[0]).toMatch(/Every way there leaves before/);
  });

  it('surprises are seeded, reproducible, re-rollable and always feasible', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 300; seed++) {
      const s = pickSurprise(d, seed);
      expect(['agra', 'rishikesh']).toContain(s.pickId);
      expect(pickSurprise(d, seed)).toEqual(s);
      expect(pickSurprise(d, s.nextSeed).pickId).not.toBe(s.pickId);
      seen.add(s.pickId!);
    }
    expect(seen).toEqual(new Set(['agra', 'rishikesh']));
  });

  it('“two days from Friday evening” ends Sunday 18:00, which rules out the 19:30 Agra return', () => {
    const r = discover('From Delhi, two days from Friday evening, surprise me');
    expect(r.i.surprise?.value).toBe(true);
    expect(r.d.assessments.filter((x) => x.passes).map((x) => x.candidateId)).toEqual([
      'rishikesh',
    ]);
    expect(r.a('agra').fix).toMatch(/back by Sun, 19:30/);
  });

  it('when nothing fits, the surprise is empty and every exclusion has a checked fix', () => {
    const r = discover('From Delhi, I have Saturday 9am to Saturday 6pm');
    const s = pickSurprise(r.d, 9);
    expect(s.pickId).toBeNull();
    expect(s.eligible).toEqual([]);
    expect(s.reason).toMatch(/Nothing passes every rule/);
    expect(s.excluded).toHaveLength(4);
    for (const x of s.excluded) expect(x.fix).toMatch(/^Works if/);
    // The suggested Rishikesh deadline really is the earliest that works under the same rules.
    const rk = r.party.candidates.find((c) => c.id === 'rishikesh')!;
    const at = (deadline: number) =>
      rankDestinations(
        {
          travelers: r.travelers.map((t) => ({ ...t, returnDeadline: deadline })),
          interests: [],
          objective: 'most_shared_time',
          zone: GROUP_ZONE,
        },
        [rk],
      )[0]!.feasible;
    const sun1500 = Date.parse('2027-02-14T09:30:00Z');
    expect(s.excluded.find((x) => x.candidateId === 'rishikesh')!.fix).toMatch(/Sun, 15:00/);
    expect(at(sun1500)).toBe(true);
    expect(at(sun1500 - 60_000)).toBe(false);
  });
});

describe('every surprise satisfies the same rules (budgets × windows × seeds)', () => {
  it('never returns an infeasible, over-budget or unconfirmed destination', () => {
    const windows = ['', ' I have Saturday 9am to Sunday 8pm.', ' two days from Friday evening.'];
    for (const w of windows)
      for (let rupees = 3000; rupees <= 9000; rupees += 1000) {
        const r = discover(`Two friends from Delhi.${w} We have ₹${rupees} each, where can we go?`);
        for (let seed = 1; seed <= 25; seed++) {
          const s = pickSurprise(r.d, seed);
          if (s.pickId === null) {
            expect(r.d.assessments.some((x) => x.passes)).toBe(false);
            continue;
          }
          const rank = r.ranked.find((x) => x.candidateId === s.pickId)!;
          expect(rank.feasible).toBe(true);
          expect(rank.fitsAllBudgets).toBe(true);
          expect(rank.maxPersonalMinor!).toBeLessThanOrEqual(rupees * 100);
          if (r.window) {
            const c = r.party.candidates.find((x) => x.id === s.pickId)!;
            for (const ch of rank.choices) {
              const out = c.options.find((o) => o.id === ch.outId)!;
              const back = c.options.find((o) => o.id === ch.backId)!;
              expect(out.legs[0]!.depart).toBeGreaterThanOrEqual(r.window.start);
              expect(back.legs.at(-1)!.arrive).toBeLessThanOrEqual(r.window.end);
            }
          }
        }
      }
  });
});
