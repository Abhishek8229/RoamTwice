import { canonicalJson } from './hash';
import type { PlanDocument } from './plan';

/**
 * Three-way merge of plan documents by stable entity IDs (F07).
 * Field-level for entities changed on both sides; explicit conflicts otherwise.
 */
export const COLLECTIONS = [
  'travelers',
  'places',
  'days',
  'events',
  'charges',
  'levers',
  'routes',
] as const;
export type Collection = (typeof COLLECTIONS)[number];

export type ConflictKind = 'edit_edit' | 'delete_edit' | 'add_add' | 'reorder' | 'dangling';

export interface MergeConflict {
  readonly id: string;
  readonly kind: ConflictKind;
  readonly collection: Collection | 'plan';
  readonly entityId: string;
  readonly field?: string;
  readonly base: unknown;
  readonly ours: unknown;
  readonly theirs: unknown;
  readonly description: string;
}

export type Resolution = 'ours' | 'theirs' | 'base';

export interface MergeResult {
  readonly merged: PlanDocument;
  readonly conflicts: readonly MergeConflict[];
  readonly changes: { readonly fromOurs: number; readonly fromTheirs: number };
}

const eq = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

type Entity = { id: string } & Record<string, unknown>;

function byId(list: readonly unknown[]): Map<string, Entity> {
  return new Map((list as Entity[]).map((x) => [x.id, x]));
}

export function threeWayMerge(
  base: PlanDocument,
  ours: PlanDocument,
  theirs: PlanDocument,
  resolutions: Readonly<Record<string, Resolution>> = {},
): MergeResult {
  const conflicts: MergeConflict[] = [];
  let fromTheirs = 0;
  const pick = (c: MergeConflict, fallback: unknown): unknown => {
    const r = resolutions[c.id];
    if (!r) {
      conflicts.push(c);
      return fallback;
    }
    return r === 'ours' ? c.ours : r === 'theirs' ? c.theirs : c.base;
  };

  const merged: Record<string, unknown> = { ...ours };
  if (
    !eq(base.title, ours.title) &&
    !eq(base.title, theirs.title) &&
    !eq(ours.title, theirs.title)
  ) {
    merged.title = pick(
      {
        id: 'plan:title',
        kind: 'edit_edit',
        collection: 'plan',
        entityId: 'plan',
        field: 'title',
        base: base.title,
        ours: ours.title,
        theirs: theirs.title,
        description: 'Both branches renamed the plan',
      },
      ours.title,
    );
  } else if (eq(base.title, ours.title)) merged.title = theirs.title;

  for (const col of COLLECTIONS) {
    const b = byId(base[col]);
    const o = byId(ours[col]);
    const t = byId(theirs[col]);
    // Preserve order: ours order first, then entities only in theirs, in their order.
    const order = [
      ...new Set([
        ...ours[col].map((x) => (x as Entity).id),
        ...theirs[col].map((x) => (x as Entity).id),
      ]),
    ];
    const out: Entity[] = [];
    for (const id of order) {
      const bv = b.get(id);
      const ov = o.get(id);
      const tv = t.get(id);
      const conflictId = `${col}:${id}`;
      if (!bv) {
        if (ov && tv && !eq(ov, tv)) {
          const v = pick(
            {
              id: conflictId,
              kind: 'add_add',
              collection: col,
              entityId: id,
              base: null,
              ours: ov,
              theirs: tv,
              description: `Both branches added a different ${col.slice(0, -1)} with id ${id}`,
            },
            ov,
          );
          if (v) out.push(v as Entity);
        } else if (ov ?? tv) {
          if (!ov) fromTheirs++;
          out.push((ov ?? tv)!);
        }
        continue;
      }
      if (!ov && !tv) continue; // deleted on both sides
      if (!ov || !tv) {
        const survivor = (ov ?? tv)!;
        if (eq(survivor, bv)) {
          // Deleted on one side, untouched on the other → delete.
          if (!tv) fromTheirs++;
          continue;
        }
        const v = pick(
          {
            id: conflictId,
            kind: 'delete_edit',
            collection: col,
            entityId: id,
            base: bv,
            ours: ov ?? null,
            theirs: tv ?? null,
            description: `${col.slice(0, -1)} ${id} was deleted on one branch and edited on the other`,
          },
          ov ?? null,
        );
        if (v) out.push(v as Entity);
        continue;
      }
      if (eq(ov, tv) || eq(tv, bv)) {
        out.push(ov);
        continue;
      }
      if (eq(ov, bv)) {
        fromTheirs++;
        out.push(tv);
        continue;
      }
      // Both edited: merge field by field.
      const fields = new Set([...Object.keys(bv), ...Object.keys(ov), ...Object.keys(tv)]);
      const res: Entity = { id } as Entity;
      for (const f of fields) {
        if (f === 'id') continue;
        const bf = bv[f];
        const of = ov[f];
        const tf = tv[f];
        let v: unknown;
        if (eq(of, tf) || eq(tf, bf)) v = of;
        else if (eq(of, bf)) {
          v = tf;
          fromTheirs++;
        } else {
          v = pick(
            {
              id: `${conflictId}:${f}`,
              kind: f === 'after' ? 'reorder' : 'edit_edit',
              collection: col,
              entityId: id,
              field: f,
              base: bf,
              ours: of,
              theirs: tf,
              description:
                f === 'after'
                  ? `Both branches moved ${String(ov.title ?? id)}`
                  : `Both branches changed ${f} of ${String(ov.title ?? ov.name ?? id)}`,
            },
            of,
          );
        }
        if (v !== undefined) res[f] = v;
      }
      out.push(res);
    }
    merged[col] = out;
  }
  const fromOurs = COLLECTIONS.reduce(
    (acc, col) => acc + ours[col].filter((x) => !base[col].some((y) => eq(x, y))).length,
    0,
  );

  const doc = merged as unknown as PlanDocument;
  // Dangling references after merge (e.g. dependency on an event deleted by the other side).
  const eventIds = new Set(doc.events.map((e) => e.id));
  for (const e of doc.events) {
    for (const a of e.after) {
      if (!eventIds.has(a)) {
        conflicts.push({
          id: `dangling:${e.id}:${a}`,
          kind: 'dangling',
          collection: 'events',
          entityId: e.id,
          field: 'after',
          base: null,
          ours: e.after,
          theirs: null,
          description: `${e.title} depends on a stop that no longer exists`,
        });
      }
    }
  }
  const fixed: PlanDocument = {
    ...doc,
    events: doc.events.map((e) => ({ ...e, after: e.after.filter((a) => eventIds.has(a)) })),
  };
  return { merged: fixed, conflicts, changes: { fromOurs, fromTheirs } };
}

/** Entity-level diff between two documents for the comparison view. */
export interface EntityChange {
  readonly collection: Collection;
  readonly id: string;
  readonly change: 'added' | 'removed' | 'modified';
  readonly fields?: readonly string[];
}

export function diffPlans(a: PlanDocument, b: PlanDocument): EntityChange[] {
  const out: EntityChange[] = [];
  for (const col of COLLECTIONS) {
    const am = byId(a[col]);
    const bm = byId(b[col]);
    for (const [id, av] of am) {
      const bv = bm.get(id);
      if (!bv) out.push({ collection: col, id, change: 'removed' });
      else if (!eq(av, bv)) {
        const fields = [...new Set([...Object.keys(av), ...Object.keys(bv)])].filter(
          (f) => !eq(av[f], bv[f]),
        );
        out.push({ collection: col, id, change: 'modified', fields });
      }
    }
    for (const id of bm.keys()) if (!am.has(id)) out.push({ collection: col, id, change: 'added' });
  }
  return out;
}
