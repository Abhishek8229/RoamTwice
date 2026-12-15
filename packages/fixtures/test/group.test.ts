import { describe, expect, it } from 'vitest';
import { rankDestinations } from '@roamtwice/domain';
import {
  GROUP_BUDGETS,
  GROUP_CANDIDATES,
  GROUP_INTERESTS,
  GROUP_TRAVELERS,
  GROUP_ZONE,
  withEarlierDeadline,
} from '../src/groupTrip';

const rank = (
  travelers = GROUP_TRAVELERS,
  objective: Parameters<typeof rankDestinations>[0]['objective'] = 'most_shared_time',
) =>
  rankDestinations(
    { travelers, interests: GROUP_INTERESTS, objective, zone: GROUP_ZONE, budgets: GROUP_BUDGETS },
    GROUP_CANDIDATES,
  );

describe('multi-origin meeting optimisation (F05, scenario B)', () => {
  it('never lets an option with unknown costs win on cost', () => {
    // Make Mussoorie's fares unknown: its known part is now far cheaper than Rishikesh's total.
    const unknownFares = GROUP_CANDIDATES.map((c) =>
      c.id === 'mussoorie'
        ? {
            ...c,
            options: c.options.map((o) => ({
              ...o,
              legs: o.legs.map((l) => ({ ...l, costMinor: null })),
            })),
          }
        : c,
    );
    const r = rankDestinations(
      {
        travelers: GROUP_TRAVELERS,
        interests: GROUP_INTERESTS,
        objective: 'lowest_group_cost',
        zone: GROUP_ZONE,
      },
      unknownFares,
    );
    const ms = r.find((x) => x.candidateId === 'mussoorie')!;
    const rk = r.find((x) => x.candidateId === 'rishikesh')!;
    expect(ms.costKnown).toBe(false);
    expect(rk.costKnown).toBe(true);
    expect(ms.groupCostMinor!).toBeLessThan(rk.groupCostMinor!);
    expect(rk.rank).toBe(1);
    expect(ms.rank).toBe(2);
    expect(ms.unknowns.join(' ')).toMatch(/lower bound/);
  });

  it('ranks feasible destinations and explains the infeasible one', () => {
    const r = rank();
    expect(r.filter((x) => x.feasible).map((x) => x.candidateId)).toEqual([
      'mussoorie',
      'rishikesh',
    ]);
    const kasol = r.find((x) => x.candidateId === 'kasol')!;
    expect(kasol.feasible).toBe(false);
    expect(kasol.blockers.some((b) => b.code === 'overnight' && b.travelerId === 'friend-4')).toBe(
      true,
    );
  });

  it('explains why the cheapest destination yields less shared time', () => {
    const r = rank();
    const rk = r.find((x) => x.candidateId === 'rishikesh')!;
    const ms = r.find((x) => x.candidateId === 'mussoorie')!;
    expect(rk.groupCostMinor!).toBeLessThan(ms.groupCostMinor!);
    expect(rk.sharedMin).toBeLessThan(ms.sharedMin);
    expect(rk.reasons.join(' ')).toMatch(
      /Cheapest option, but \d+ h less time together than Mussoorie & Dhanaulti because the last traveler arrives \d+ h later and the first traveler must leave \d+ h earlier/,
    );
  });

  it('changing one traveler’s deadline eliminates an option and reshuffles the ranking', () => {
    const r = rank(withEarlierDeadline(GROUP_TRAVELERS));
    expect(r.find((x) => x.candidateId === 'mussoorie')!.feasible).toBe(false);
    expect(r.find((x) => x.candidateId === 'mussoorie')!.blockers[0]!.code).toBe('deadline');
    expect(r.filter((x) => x.feasible).map((x) => x.candidateId)).toEqual(['rishikesh']);
  });

  it('objectives change the order with stable tie-breaking', () => {
    expect(
      rank(GROUP_TRAVELERS, 'lowest_group_cost').filter((x) => x.feasible)[0]!.candidateId,
    ).toBe('rishikesh');
    expect(JSON.stringify(rank())).toBe(JSON.stringify(rank()));
  });

  it('affordability is computed per traveler and summarised without amounts', () => {
    const ms = rank().find((x) => x.candidateId === 'mussoorie')!;
    expect(ms.fitsAllBudgets).toBe(true);
    expect(Object.values(ms.affordability ?? {})).toEqual([
      'within',
      'within',
      'within',
      'within',
      'within',
    ]);
  });
});

describe('intake answers change the comparison (F01 → F05)', () => {
  it('a stay-only budget is compared without travel, a tight budget door to door is not', () => {
    const tight = Object.fromEntries(GROUP_TRAVELERS.map((t) => [t.id, 300_000])); // ₹3,000 each
    const run = (budgetCovers: 'door_to_door' | 'local_only') =>
      rankDestinations(
        {
          travelers: GROUP_TRAVELERS,
          interests: GROUP_INTERESTS,
          objective: 'most_shared_time',
          zone: GROUP_ZONE,
          budgets: tight,
          budgetCovers,
        },
        GROUP_CANDIDATES,
      ).filter((r) => r.feasible);
    const door = run('door_to_door');
    const local = run('local_only');
    const c = GROUP_CANDIDATES.find((x) => x.id === door[0]!.candidateId)!;
    expect(door[0]!.fitsAllBudgets).toBe(false);
    // Same ranking facts; only the affordability verdict changes with what the budget covers.
    expect(local.map((r) => r.candidateId)).toEqual(door.map((r) => r.candidateId));
    expect(local[0]!.fitsAllBudgets).toBe((c.localCostPerPersonMinor ?? Infinity) <= 300_000);
  });

  it('an earlier common return time removes options instead of silently stretching the plan', () => {
    const early = GROUP_TRAVELERS.map((t) => ({
      ...t,
      returnDeadline: t.returnDeadline - 12 * 3600_000,
    }));
    const feasibleNow = rank().filter((r) => r.feasible).length;
    const feasibleEarly = rank(early).filter((r) => r.feasible).length;
    expect(feasibleEarly).toBeLessThanOrEqual(feasibleNow);
    for (const r of rank(early).filter((x) => !x.feasible))
      expect(r.blockers.length).toBeGreaterThan(0);
  });
});
