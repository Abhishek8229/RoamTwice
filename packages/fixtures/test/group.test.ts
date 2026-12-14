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
