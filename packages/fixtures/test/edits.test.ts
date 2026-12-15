import { describe, expect, it } from 'vitest';
import { evaluate, proposeEdits } from '@roamtwice/domain';
import { JAIPUR_PLAN as plan, JAIPUR_PRIVATE as priv } from '../src/jaipur';

describe('conversational edits (F01)', () => {
  it('turns several instructions into explicit commands and a diff', () => {
    const p = proposeEdits(
      plan,
      'skip the rooftop cafe, add 30 min to Hawa Mahal and start Sunday at 9am',
    );
    expect(p.notUnderstood).toEqual([]);
    expect(p.commands.map((c) => c.type)).toEqual(['event.remove', 'event.update', 'day.update']);
    expect(p.understood[0]).toMatch(/Remove “Rooftop café/);
    expect(p.understood[1]).toMatch(/Hawa Mahal.*was/);
    expect(p.understood[2]).toBe('Start Sunday 14 Feb at 09:00 (was 10:00)');
    expect(p.changes.some((c) => c.collection === 'events' && c.change === 'removed')).toBe(true);
    // The proposal is a valid plan the engine can evaluate; nothing was saved.
    expect(evaluate(p.after, priv).events.length).toBeGreaterThan(0);
    expect(plan.events.some((e) => e.id === 'rooftop-cafe')).toBe(true);
  });

  it('splits on "and" even before words it does not understand, except inside a stop name', () => {
    const p = proposeEdits(plan, 'add 45 min to Hawa Mahal and fly to the moon');
    expect(p.commands.map((c) => c.type)).toEqual(['event.update']);
    expect(p.notUnderstood.map((x) => x.text)).toEqual(['fly to the moon']);
    const named = {
      ...plan,
      events: plan.events.map((e) =>
        e.id === 'hawa-mahal' ? { ...e, title: 'Hawa Mahal and Courtyard' } : e,
      ),
    };
    const q = proposeEdits(named, 'add 20 min to Hawa Mahal and Courtyard');
    expect(q.notUnderstood).toEqual([]);
    expect(q.understood[0]).toMatch(/Hawa Mahal and Courtyard/);
  });

  it('refuses unsafe or ambiguous edits and says why', () => {
    // Two lunches make 'lunch' ambiguous.
    const twoLunches = {
      ...plan,
      events: plan.events.map((e) => (e.id === 'lunch' ? { ...e, title: 'Old city lunch' } : e)),
    };
    const p = proposeEdits(twoLunches, 'remove the 18:30 train, skip lunch, dance on the roof');
    expect(p.commands).toHaveLength(0);
    expect(p.notUnderstood.map((x) => x.reason)).toEqual([
      expect.stringMatching(/fixed booking/),
      expect.stringMatching(/matches 2 stops/),
      expect.stringMatching(/not a supported edit/),
    ]);
  });

  it('handles traveler-specific skips and reordering', () => {
    const p = proposeEdits(
      plan,
      'Kabir skips Johari Bazaar; move rooftop cafe before Johari Bazaar',
    );
    expect(p.notUnderstood).toEqual([]);
    const upd = p.commands[0]!;
    expect(upd).toMatchObject({ type: 'event.update', eventId: 'johari-bazaar' });
    expect(p.after.events.find((e) => e.id === 'johari-bazaar')!.attendees).not.toContain(
      'guest-3',
    );
    expect(p.commands[1]).toMatchObject({ type: 'event.reorder', beforeEventId: 'johari-bazaar' });
  });
});
