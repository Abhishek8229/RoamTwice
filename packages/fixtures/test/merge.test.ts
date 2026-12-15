import { describe, expect, it } from 'vitest';
import { applyCommands, diffPlans, threeWayMerge, type PlanDocument } from '@roamtwice/domain';
import { JAIPUR_PLAN as base } from '../src/jaipur';

const edit = (doc: PlanDocument, commands: Parameters<typeof applyCommands>[1]) =>
  applyCommands(doc, commands);
const dur = (doc: PlanDocument, id: string) => doc.events.find((e) => e.id === id)?.durationMin;

describe('three-way merge (F07)', () => {
  it('merges independent changes from both sides without conflicts', () => {
    const ours = edit(base, [
      { type: 'event.update', eventId: 'hawa-mahal', patch: { durationMin: 75 } },
    ]);
    const theirs = edit(base, [
      { type: 'plan.rename', title: 'Jaipur, slower' },
      { type: 'event.update', eventId: 'lunch', patch: { durationMin: 55 } },
    ]);
    const r = threeWayMerge(base, ours, theirs);
    expect(r.conflicts).toEqual([]);
    expect(dur(r.merged, 'hawa-mahal')).toBe(75);
    expect(r.merged.title).toBe('Jaipur, slower');
    expect(dur(r.merged, 'lunch')).toBe(55);
    expect(r.changes.fromTheirs).toBeGreaterThan(0);
  });

  it('reports an edit/edit conflict on the same field and applies the chosen resolution', () => {
    const ours = edit(base, [
      { type: 'event.update', eventId: 'hawa-mahal', patch: { durationMin: 75 } },
    ]);
    const theirs = edit(base, [
      { type: 'event.update', eventId: 'hawa-mahal', patch: { durationMin: 30 } },
    ]);
    const r = threeWayMerge(base, ours, theirs);
    expect(r.conflicts).toHaveLength(1);
    const c = r.conflicts[0]!;
    expect(c).toMatchObject({ kind: 'edit_edit', entityId: 'hawa-mahal', ours: 75, theirs: 30 });
    for (const [choice, expected] of [
      ['ours', 75],
      ['theirs', 30],
      ['base', dur(base, 'hawa-mahal')],
    ] as const) {
      const resolved = threeWayMerge(base, ours, theirs, { [c.id]: choice });
      expect(resolved.conflicts).toEqual([]);
      expect(dur(resolved.merged, 'hawa-mahal')).toBe(expected);
    }
  });

  it('reports delete/edit when one side removes a stop the other changed', () => {
    const ours = edit(base, [{ type: 'event.remove', eventId: 'rooftop-cafe' }]);
    const theirs = edit(base, [
      {
        type: 'event.update',
        eventId: 'rooftop-cafe',
        patch: { durationMin: (dur(base, 'rooftop-cafe') ?? 60) + 17 },
      },
    ]);
    const r = threeWayMerge(base, ours, theirs);
    expect(r.conflicts.map((c) => c.kind)).toContain('delete_edit');
    expect(r.conflicts.find((c) => c.kind === 'delete_edit')!.entityId).toBe('rooftop-cafe');
  });

  it('is symmetric for identical changes and diffPlans lists what changed', () => {
    const same = edit(base, [
      { type: 'event.update', eventId: 'hawa-mahal', patch: { durationMin: 60 } },
    ]);
    expect(threeWayMerge(base, same, same).conflicts).toEqual([]);
    const changes = diffPlans(base, same);
    expect(changes.some((c) => c.collection === 'events' && c.id === 'hawa-mahal')).toBe(true);
    expect(diffPlans(base, base)).toEqual([]);
  });
});
