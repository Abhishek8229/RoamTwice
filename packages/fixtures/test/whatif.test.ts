import { describe, expect, it } from 'vitest';
import { addedExperienceId, evaluate, findRepairs, type Perturbation } from '@roamtwice/domain';
import { JAIPUR_PLAN as plan, JAIPUR_PRIVATE as priv } from '../src/jaipur';

describe('what-if: add an experience and extend a stop (F03)', () => {
  const base = evaluate(plan, priv);
  const at = (r: typeof base, id: string) => r.events.find((e) => e.id === id)!;

  it('inserts the experience after the chosen stop and pushes what followed it', () => {
    const add: Perturbation = {
      type: 'experience.add',
      afterEventId: 'hawa-mahal',
      title: 'Lassi at Lassiwala',
      durationMin: 40,
    };
    const r = evaluate(plan, priv, { scenario: [add] });
    const added = at(r, addedExperienceId(add));
    expect(added.title).toBe('Lassi at Lassiwala');
    expect(added.start).toBe(at(r, 'hawa-mahal').end);
    // Every stop that used to follow Hawa Mahal now follows the new one.
    const followers = plan.events.filter((e) => e.after.includes('hawa-mahal'));
    expect(followers.length).toBeGreaterThan(0);
    for (const f of followers) expect(at(r, f.id).start).toBeGreaterThanOrEqual(added.end);
    // The stored plan is unchanged.
    expect(plan.events.some((e) => e.id === added.id)).toBe(false);
    expect(evaluate(plan, priv).inputHash).toBe(base.inputHash);
  });

  it('a too-long addition breaks the train home and the smallest repair is offered', () => {
    const add: Perturbation = {
      type: 'experience.add',
      afterEventId: 'hawa-mahal',
      title: 'Long cooking class',
      durationMin: 240,
    };
    const r = evaluate(plan, priv, { scenario: [add] });
    expect(r.feasible).toBe(false);
    const fix = findRepairs(plan, priv, { scenario: [add] });
    expect(fix.best).toBeDefined();
    expect(fix.best!.result.feasible).toBe(true);
  });

  it('a stop that runs longer pushes later stops by the same amount', () => {
    const r = evaluate(plan, priv, {
      scenario: [{ type: 'event.delay', eventId: 'hawa-mahal', minutes: 30 }],
    });
    const next = plan.events.find((e) => e.after.includes('hawa-mahal'))!;
    expect((at(r, next.id).start - at(base, next.id).start) / 60_000).toBe(30);
  });
});
