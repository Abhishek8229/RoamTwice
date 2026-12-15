import { describe, expect, it } from 'vitest';
import {
  evaluate,
  findRepairs,
  formatClock,
  searchBySize,
  eligibleLevers,
  solverProblem,
  withSolverProposal,
  type Perturbation,
} from '@roamtwice/domain';
import {
  CAFE_EVENT_ID,
  CANCELLING_TRAVELER_ID,
  JAIPUR_PLAN as plan,
  JAIPUR_PRIVATE as priv,
  JAIPUR_ZONE,
} from '../src/jaipur';

const rupees = (minor: number) => minor / 100;
const arrival = (r: ReturnType<typeof evaluate>) =>
  formatClock(r.events.find((e) => e.id === 'arrive-station')!.start, JAIPUR_ZONE);
const cost = (r: ReturnType<typeof evaluate>, id = 'guest-1') => rupees(r.travelers[id]!.costMinor);

function scenario(cancel: boolean, delay: number): Perturbation[] {
  const s: Perturbation[] = [];
  if (cancel) s.push({ type: 'participant.withdraw', participantId: CANCELLING_TRAVELER_ID });
  if (delay) s.push({ type: 'day.delay', dayId: 'sunday', minutes: delay });
  return s;
}

describe('Jaipur reference scenario (Section 14A)', () => {
  it('baseline: ₹7,700 each, 17:30 arrival, 60 minutes before departure', () => {
    const r = evaluate(plan, priv);
    expect(r.feasible).toBe(true);
    for (const id of r.participants) expect(cost(r, id)).toBe(7700);
    expect(arrival(r)).toBe('17:30');
    expect(r.events.find((e) => e.id === 'train-home')!.slackMin).toBe(60);
  });

  it('one friend cancels: ₹8,300 each before repair; shared stay ₹3,000 each', () => {
    const r = evaluate(plan, priv, { scenario: scenario(true, 0) });
    expect(r.participants).toHaveLength(4);
    expect(cost(r)).toBe(8300);
    const stay = r.lines.filter((l) => l.chargeId === 'stay-main');
    expect(stay.every((l) => l.amountMinor === 3000_00)).toBe(true);
    expect(r.travelers[CANCELLING_TRAVELER_ID]!.costMinor).toBe(0);
    expect(r.issues.filter((i) => i.ruleId === 'R-BUDGET-CEILING')).toHaveLength(4);
  });

  it('cancel + 90 min late: ₹8,300, 19:00 arrival, train missed by 30 and target by 75', () => {
    const r = evaluate(plan, priv, { scenario: scenario(true, 90) });
    expect(cost(r)).toBe(8300);
    expect(arrival(r)).toBe('19:00');
    const missed = r.issues.find((i) => i.ruleId === 'R-CONN-MISSED')!;
    expect(missed.detail?.missedByMin).toBe(30);
    expect(missed.detail?.targetMissedByMin).toBe(75);
    expect(r.feasible).toBe(false);
  });

  it('café unlocked: skip café, ₹7,800, 17:30, saving ₹500 per remaining traveler', () => {
    const out = findRepairs(plan, priv, { scenario: scenario(true, 90) });
    expect(out.status).toBe('repaired');
    expect(out.best!.leverIds).toEqual(['skip-cafe']);
    expect(cost(out.best!.result)).toBe(7800);
    expect(arrival(out.best!.result)).toBe('17:30');
    expect(
      rupees(
        out.best!.result.travelers['guest-1']!.costMinor -
          out.disrupted.travelers['guest-1']!.costMinor,
      ),
    ).toBe(-500);
    expect(out.alternative).toBeDefined();
  });

  it('café protected: cheaper stay, shorter shopping and lunch; ₹7,700, 17:45, exactly 45 min buffer', () => {
    const out = findRepairs(plan, priv, { scenario: scenario(true, 90), locks: [CAFE_EVENT_ID] });
    expect(out.status).toBe('repaired');
    expect([...out.best!.leverIds].sort()).toEqual([
      'shorten-bazaar',
      'shorten-lunch',
      'swap-stay',
    ]);
    expect(cost(out.best!.result)).toBe(7700);
    expect(arrival(out.best!.result)).toBe('17:45');
    expect(out.best!.result.events.find((e) => e.id === 'train-home')!.slackMin).toBe(45);
    expect(out.best!.result.events.find((e) => e.id === CAFE_EVENT_ID)!.status).toBe('scheduled');
  });

  it('café protected, 120 min late: no repair; earliest 18:15; start 30 min earlier', () => {
    const out = findRepairs(plan, priv, { scenario: scenario(true, 120), locks: [CAFE_EVENT_ID] });
    expect(out.status).toBe('infeasible');
    expect(out.best).toBeUndefined();
    expect(arrival(out.closest!.result)).toBe('18:15');
    const start = out.relaxations.find((x) => x.kind === 'start_earlier')!;
    expect(start.minutes).toBe(30);
    expect(start.message).toBe(
      'Starting 30 minutes earlier would restore the required buffer with the time cuts.',
    );
    expect(out.relaxations.some((x) => x.kind === 'unlock')).toBe(true);
  });

  it('boundary: arrival 17:45 is allowed, 17:46 is not', () => {
    const ok = evaluate(plan, priv, {
      scenario: [{ type: 'day.delay', dayId: 'sunday', minutes: 15 }],
    });
    expect(arrival(ok)).toBe('17:45');
    expect(ok.feasible).toBe(true);
    const late = evaluate(plan, priv, {
      scenario: [{ type: 'day.delay', dayId: 'sunday', minutes: 16 }],
    });
    expect(arrival(late)).toBe('17:46');
    expect(late.feasible).toBe(false);
    expect(late.issues[0]!.ruleId).toBe('R-CONN-BUFFER');
  });

  it('a lock never lets a protected item change', () => {
    const r = evaluate(plan, priv, {
      scenario: scenario(true, 90),
      choices: ['skip-cafe'],
      locks: [CAFE_EVENT_ID],
    });
    expect(r.events.find((e) => e.id === CAFE_EVENT_ID)!.status).toBe('scheduled');
    expect(r.issues.some((i) => i.ruleId === 'R-LOCK-VIOLATION')).toBe(true);
  });

  it('identical inputs give identical results', () => {
    const a = evaluate(plan, priv, { scenario: scenario(true, 45) });
    const b = evaluate(plan, priv, { scenario: scenario(true, 45) });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.inputHash).toBe(b.inputHash);
  });
});

/**
 * Independent arithmetic oracle for the fixture. It knows only the published rules:
 * arrival = 17:30 + delay − cuts; cost = stay ÷ travelers + ₹4,800 + café; limits 17:45 and ₹8,000.
 * It evaluates all 16 combinations and ranks by (changes, lost minutes, stable order).
 */
const LEVERS = [
  { id: 'swap-stay', save: 0, lost: 0, stay: 9600 },
  { id: 'skip-cafe', save: 90, lost: 90, cafe: true },
  { id: 'shorten-bazaar', save: 60, lost: 60 },
  { id: 'shorten-lunch', save: 15, lost: 15 },
] as const;

function oracle(cancel: boolean, lock: boolean, delay: number) {
  const n = cancel ? 4 : 5;
  const options: {
    ids: string[];
    changes: number;
    lost: number;
    order: string;
    arrivalMin: number;
    cost: number;
  }[] = [];
  for (let mask = 0; mask < 16; mask++) {
    const chosen = LEVERS.filter((_, i) => (mask >> i) & 1);
    if (lock && chosen.some((l) => 'cafe' in l)) continue;
    const stay = chosen.some((l) => 'stay' in l) ? 9600 : 12000;
    const cafe = chosen.some((l) => 'cafe' in l) ? 0 : 500;
    const arrivalMin = 17 * 60 + 30 + delay - chosen.reduce((a, l) => a + l.save, 0);
    const c = stay / n + 4800 + cafe;
    if (arrivalMin <= 17 * 60 + 45 && c <= 8000) {
      options.push({
        ids: chosen.map((l) => l.id),
        changes: chosen.length,
        lost: chosen.reduce((a, l) => a + l.lost, 0),
        order: chosen.map((l) => LEVERS.indexOf(l)).join(','),
        arrivalMin,
        cost: c,
      });
    }
  }
  options.sort(
    (a, b) => a.changes - b.changes || a.lost - b.lost || a.order.localeCompare(b.order),
  );
  return options[0] ?? null;
}

describe('Jaipur: all 36 input states against the oracle', () => {
  const states: [boolean, boolean, number][] = [];
  for (const cancel of [false, true])
    for (const lock of [false, true])
      for (let d = 0; d <= 120; d += 15) states.push([cancel, lock, d]);

  it('has 36 states, 32 feasible-or-repairable, 4 infeasible', () => {
    expect(states).toHaveLength(36);
    const infeasible = states.filter(([c, l, d]) => oracle(c, l, d) === null);
    expect(infeasible.map(([c, l, d]) => `${c}/${l}/${d}`).sort()).toEqual([
      'false/true/105',
      'false/true/120',
      'true/true/105',
      'true/true/120',
    ]);
  });

  it.each(states)('cancel=%s lock=%s delay=%i', (cancel, lock, delay) => {
    const expected = oracle(cancel, lock, delay);
    const req = { scenario: scenario(cancel, delay), locks: lock ? [CAFE_EVENT_ID] : [] };
    const out = findRepairs(plan, priv, req);
    if (expected === null) {
      expect(out.status).toBe('infeasible');
      return;
    }
    if (expected.changes === 0) {
      expect(out.status).toBe('not_needed');
      expect(out.disrupted.feasible).toBe(true);
      return;
    }
    expect(out.status).toBe('repaired');
    expect([...out.best!.leverIds].sort()).toEqual([...expected.ids].sort());
    const r = out.best!.result;
    expect(r.feasible).toBe(true);
    expect(cost(r)).toBe(expected.cost);
    const mins = expected.arrivalMin;
    expect(arrival(r)).toBe(
      `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`,
    );

    // The size-ordered search (used when there are too many levers for 2^n) agrees with the oracle.
    const { eligible } = eligibleLevers(plan, req.scenario, req.locks);
    const bySize = searchBySize(plan, priv, req, eligible, out.disrupted);
    const bestBySize = [...bySize.feasible].sort(
      (a, b) =>
        a.changes - b.changes ||
        a.lostExperienceMin - b.lostExperienceMin ||
        a.addedCostMinor - b.addedCostMinor ||
        a.key.localeCompare(b.key),
    )[0]!;
    expect([...bestBySize.leverIds].sort()).toEqual([...expected.ids].sort());
  });
});

describe('external solver proposals are revalidated (F03, optional optimizer)', () => {
  const req = { scenario: scenario(true, 90) };

  it('describes levers as additive effects without names or ceilings', () => {
    const p = solverProblem(plan, priv, req);
    expect(p.need_min).toBe(75); // 90 min late minus 15 min of slack before the 17:45 buffer
    expect(p.levers.map((l) => l.id)).toEqual([
      'swap-stay',
      'skip-cafe',
      'shorten-bazaar',
      'shorten-lunch',
    ]);
    const keys = [
      ...Object.keys(p.over_minor),
      ...p.levers.flatMap((l) => Object.keys(l.saves_minor)),
    ];
    expect(keys.every((k) => /^t\d+$/.test(k))).toBe(true);
    expect(JSON.stringify(p)).not.toContain('guest-');
    expect(Object.keys(p.over_minor)).toHaveLength(4); // ₹8,300 > ₹8,000 for the four who stay
  });

  it('adopts only feasible proposals the engine confirms, and never a worse one', () => {
    const exact = findRepairs(plan, priv, req);
    expect(exact.status).toBe('repaired');
    const worse = withSolverProposal(plan, priv, req, exact, [
      'swap-stay',
      'shorten-bazaar',
      'shorten-lunch',
    ]);
    expect(worse.adopted).toBe(false);
    expect(withSolverProposal(plan, priv, req, exact, ['made-up']).reason).toMatch(/unknown/);
    expect(withSolverProposal(plan, priv, req, exact, ['shorten-lunch']).reason).toMatch(
      /engine rejected/,
    );

    // When the engine's own search runs out of time, a confirmed solver proposal fills the gap.
    const timedOut = findRepairs(plan, priv, { ...req, maxExhaustiveLevers: 0, deadlineMs: -1 });
    expect(timedOut.status).toBe('timed_out');
    const r = withSolverProposal(plan, priv, req, timedOut, exact.best!.leverIds);
    expect(r.adopted).toBe(true);
    expect(r.outcome.status).toBe('repaired');
    expect(r.outcome.solver).toBe('ortools-cp-sat');
    expect(r.outcome.best!.result.feasible).toBe(true);
  });
});
