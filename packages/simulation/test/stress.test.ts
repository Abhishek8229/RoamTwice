import { describe, expect, it } from 'vitest';
import { JAIPUR_PLAN as plan, JAIPUR_PRIVATE as priv } from '@roamtwice/fixtures';
import { defaultShocks, drawPerturbations, runStress, type StressConfig } from '../src';

describe('stress testing (F09)', () => {
  it('no shocks: a feasible baseline gives identical, all-pass outcomes', () => {
    const { summary } = runStress(plan, priv, { seed: 7, runs: 200, shocks: [], repair: false });
    expect(summary.completed).toBe(200);
    expect(summary.counts.allConstraints).toBe(200);
    expect(summary.counts.withinBudget.yes).toBe(200);
    expect(summary.extraCost.max).toBe(0);
  });

  it('a fixed 90-minute late start with repair disabled misses the train in every run', () => {
    const cfg: StressConfig = {
      seed: 1,
      runs: 300,
      repair: false,
      shocks: [
        {
          id: 'late',
          kind: 'day_delay',
          dayId: 'sunday',
          probability: 1,
          minutes: { type: 'fixed', value: 90 },
          source: 'test',
        },
      ],
    };
    const { summary } = runStress(plan, priv, cfg);
    expect(summary.counts.returnWithBuffer.no).toBe(300);
    expect(summary.causes[0]).toEqual({ ruleId: 'R-CONN-MISSED', count: 300 });
    expect(summary.fragileDay?.dayId).toBe('sunday');
  });

  it('1,000 runs are reproducible and counts reconcile with denominators', () => {
    const cfg: StressConfig = { seed: 42, runs: 1000, repair: false, shocks: defaultShocks(plan) };
    const a = runStress(plan, priv, cfg);
    const b = runStress(plan, priv, cfg);
    expect(JSON.stringify(a.summary)).toBe(JSON.stringify(b.summary));
    const s = a.summary;
    expect(s.completed).toBe(1000);
    const wb = s.counts.withinBudget;
    expect(wb.yes + wb.no + wb.unknown).toBe(1000);
    const rb = s.counts.returnWithBuffer;
    expect(rb.yes + rb.no + rb.unknown).toBe(1000);
    expect(s.histogram.reduce((x, h) => x + h.count, 0)).toBe(1000);
    expect(s.counts.allConstraints).toBeLessThan(1000);
    // Sensitivity reconciles with the same denominators and with how often each shock fired.
    const failed = 1000 - s.counts.allConstraints;
    expect(s.sensitivity.length).toBeGreaterThan(0);
    for (const x of s.sensitivity) {
      expect(x.fired + x.notFired).toBe(1000);
      expect(x.fired).toBe(s.shocksFired[x.shockId]);
      expect(x.failedWhenFired + x.failedWhenNotFired).toBe(failed);
    }
  });

  it('cancellation stops early and reports partial completion', () => {
    let calls = 0;
    const { summary } = runStress(
      plan,
      priv,
      { seed: 3, runs: 1000, repair: false, shocks: defaultShocks(plan) },
      { progressEvery: 100, onProgress: () => ++calls < 2 },
    );
    expect(summary.cancelled).toBe(true);
    expect(summary.completed).toBe(200);
  });

  it('paired comparison: the same run draws the same shock for a shared ID on another branch', () => {
    const shocks = defaultShocks(plan);
    const branch = {
      ...plan,
      events: plan.events
        .filter((e) => e.id !== 'rooftop-cafe')
        .map((e) => (e.after.includes('rooftop-cafe') ? { ...e, after: ['johari-bazaar'] } : e)),
    };
    for (let run = 0; run < 50; run++) {
      const a = drawPerturbations(plan, { seed: 9, shocks }, run).perturbations.filter(
        (p) => p.type === 'day.delay',
      );
      const b = drawPerturbations(branch, { seed: 9, shocks }, run).perturbations.filter(
        (p) => p.type === 'day.delay',
      );
      expect(b).toEqual(a);
    }
  });
});
