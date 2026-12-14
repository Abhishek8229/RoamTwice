import { intersectAll, subtract, totalLength, union, type Interval } from './interval';

export interface Availability {
  readonly travelerId: string;
  readonly windows: readonly Interval[];
  /** Personal blocked time (e.g. a work call) removed from this traveler only. */
  readonly blocked?: readonly Interval[];
}

export interface SharedTimeResult {
  readonly shared: readonly Interval[];
  readonly usable: readonly Interval[];
  readonly sharedLength: number;
  readonly usableLength: number;
  readonly personal: Readonly<Record<string, number>>;
}

/**
 * Common usable time = intersection of each traveler's (availability − personal blocks),
 * minus shared blocked intervals (e.g. a required group transfer). Shared blocks are
 * subtracted once from the intersection, never per traveler, so overlap is not double-counted.
 */
export function sharedUsableTime(
  availability: readonly Availability[],
  sharedBlocked: readonly Interval[] = [],
): SharedTimeResult {
  const personalSets = availability.map((a) => subtract(a.windows, a.blocked ?? []));
  const shared = intersectAll(personalSets);
  const usable = subtract(shared, sharedBlocked);
  const personal: Record<string, number> = {};
  availability.forEach((a, i) => {
    personal[a.travelerId] = totalLength(
      subtract(
        personalSets[i]!,
        sharedBlocked.filter((b) => shared.some((s) => b.start < s.end && s.start < b.end)),
      ),
    );
  });
  return {
    shared: union(shared),
    usable,
    sharedLength: totalLength(shared),
    usableLength: totalLength(usable),
    personal,
  };
}
