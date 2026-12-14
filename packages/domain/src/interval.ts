/** Half-open interval [start, end) in any monotonic unit (epoch ms or minutes). */
export interface Interval {
  readonly start: number;
  readonly end: number;
}

export function interval(start: number, end: number): Interval {
  if (!(end >= start)) throw new RangeError(`Interval end ${end} is before start ${start}`);
  return { start, end };
}

export function length(i: Interval): number {
  return i.end - i.start;
}

export function isEmpty(i: Interval): boolean {
  return i.end <= i.start;
}

export function contains(i: Interval, t: number): boolean {
  return t >= i.start && t < i.end;
}

export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

/** Normalise: sort, drop empties and merge overlapping or adjacent intervals. */
export function union(intervals: readonly Interval[]): Interval[] {
  const sorted = intervals
    .filter((i) => !isEmpty(i))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Interval[] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i.start <= last.end) {
      out[out.length - 1] = { start: last.start, end: Math.max(last.end, i.end) };
    } else {
      out.push({ start: i.start, end: i.end });
    }
  }
  return out;
}

export function intersectTwo(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const ua = union(a);
  const ub = union(b);
  const out: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < ua.length && j < ub.length) {
    const x = ua[i]!;
    const y = ub[j]!;
    const start = Math.max(x.start, y.start);
    const end = Math.min(x.end, y.end);
    if (start < end) out.push({ start, end });
    if (x.end < y.end) i += 1;
    else j += 1;
  }
  return out;
}

/** Intersection of several sets of intervals (e.g. each traveler's availability). */
export function intersectAll(sets: readonly (readonly Interval[])[]): Interval[] {
  if (sets.length === 0) return [];
  return sets.slice(1).reduce<Interval[]>((acc, s) => intersectTwo(acc, s), union(sets[0]!));
}

/** Remove blocked time from a set of intervals. */
export function subtract(base: readonly Interval[], blocked: readonly Interval[]): Interval[] {
  const ub = union(blocked);
  const out: Interval[] = [];
  for (const b of union(base)) {
    let cursor = b.start;
    for (const x of ub) {
      if (x.end <= cursor || x.start >= b.end) continue;
      if (x.start > cursor) out.push({ start: cursor, end: x.start });
      cursor = Math.max(cursor, x.end);
      if (cursor >= b.end) break;
    }
    if (cursor < b.end) out.push({ start: cursor, end: b.end });
  }
  return out;
}

export function totalLength(intervals: readonly Interval[]): number {
  return union(intervals).reduce((acc, i) => acc + length(i), 0);
}
