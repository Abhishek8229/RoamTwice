import type {
  EngineResult,
  LngLat,
  Mode,
  PlanDocument,
  RouteGeometry,
  ScheduledEvent,
} from '@roamtwice/domain';
import { along, haversine, polyline, type Polyline } from './geo';

/**
 * Playback index (F02). The scene is a pure function of time: sceneAt(index, t) gives the same
 * answer whether reached by playing, scrubbing backwards or a direct seek. No per-frame
 * accumulation of cost, distance or events.
 */
export interface Segment {
  readonly travelerId: string;
  readonly eventId: string | null;
  readonly t0: number;
  readonly t1: number;
  readonly kind: 'stay' | 'move';
  readonly placeId?: string;
  readonly path?: Polyline;
  readonly mode?: Mode;
  /** True when geometry is schematic/straight-line rather than routed evidence. */
  readonly estimate: boolean;
  readonly status: ScheduledEvent['status'] | 'idle';
  readonly title: string;
}

export interface SpendPoint {
  readonly t: number;
  readonly travelerId: string;
  readonly amountMinor: number;
  readonly chargeId: string;
  readonly title: string;
}

export interface PlaybackIndex {
  readonly start: number;
  readonly end: number;
  readonly zone: string;
  readonly currency: string;
  readonly travelers: readonly { id: string; name: string; color: string; withdrawn: boolean }[];
  readonly segments: Readonly<Record<string, readonly Segment[]>>;
  readonly spend: readonly SpendPoint[];
  readonly fixed: readonly ScheduledEvent[];
  readonly events: readonly ScheduledEvent[];
  readonly unknownSpend: Readonly<Record<string, number>>;
}

const NEAR_M = 450;

function placeCoord(plan: PlanDocument, id: string | undefined): LngLat | null {
  if (!id) return null;
  return plan.places.find((p) => p.id === id)?.lngLat ?? null;
}

export function routeFor(
  plan: PlanDocument,
  from: string,
  to: string,
  routeId: string | undefined,
): { path: Polyline; estimate: boolean; route?: RouteGeometry } {
  const a = placeCoord(plan, from);
  const b = placeCoord(plan, to);
  const matches = (r: RouteGeometry) => {
    if (!a || !b || r.coordinates.length < 2) return false;
    return (
      haversine(r.coordinates[0]!, a) < NEAR_M &&
      haversine(r.coordinates[r.coordinates.length - 1]!, b) < NEAR_M
    );
  };
  const byId = routeId ? plan.routes.find((r) => r.id === routeId) : undefined;
  const route = byId && matches(byId) ? byId : plan.routes.find(matches);
  if (route)
    return {
      path: polyline(route.coordinates),
      estimate: route.geometrySource !== 'osm' && route.geometrySource !== 'provider',
      route,
    };
  return { path: polyline([a ?? b ?? [0, 0], b ?? a ?? [0, 0]]), estimate: true };
}

export function buildPlayback(plan: PlanDocument, result: EngineResult): PlaybackIndex {
  const segments: Record<string, Segment[]> = {};
  const live = result.events.filter((e) => e.status !== 'cancelled' && e.status !== 'skipped');
  const start = result.tripStart;
  const end = Math.max(result.tripEnd, start + 60_000);
  for (const t of plan.travelers) {
    const segs: Segment[] = [];
    if (result.withdrawn.includes(t.id)) {
      segments[t.id] = [
        {
          travelerId: t.id,
          eventId: null,
          t0: start,
          t1: end,
          kind: 'stay',
          placeId: t.originPlaceId,
          estimate: false,
          status: 'idle',
          title: 'Not travelling',
        },
      ];
      continue;
    }
    const mine = live
      .filter((e) => e.attendees.includes(t.id))
      .sort((a, b) => a.start - b.start || a.end - b.end);
    let cursorPlace = t.originPlaceId;
    let cursorT = start;
    let stranded = false;
    const pushStay = (
      t0: number,
      t1: number,
      placeId: string,
      title: string,
      status: Segment['status'],
      eventId: string | null,
    ) => {
      if (t1 > t0)
        segs.push({
          travelerId: t.id,
          eventId,
          t0,
          t1,
          kind: 'stay',
          placeId,
          estimate: false,
          status,
          title,
        });
    };
    for (const e of mine) {
      if (e.start > cursorT) pushStay(cursorT, e.start, cursorPlace, 'Waiting', 'idle', null);
      const s = Math.max(e.start, cursorT);
      if (stranded || e.status === 'missed') {
        stranded = true;
        pushStay(s, Math.max(e.end, s), cursorPlace, `Missed: ${e.title}`, 'missed', e.id);
        cursorT = Math.max(cursorT, e.end);
        continue;
      }
      const isMove = e.kind === 'transit' || e.kind === 'transfer';
      if (isMove && e.toPlaceId) {
        const r = routeFor(plan, cursorPlace, e.toPlaceId, e.routeId);
        if (e.end > s)
          segs.push({
            travelerId: t.id,
            eventId: e.id,
            t0: s,
            t1: e.end,
            kind: 'move',
            path: r.path,
            mode: e.mode,
            estimate: r.estimate,
            status: e.status,
            title: e.title,
          });
        cursorPlace = e.toPlaceId;
      } else {
        const placeId = e.placeId ?? cursorPlace;
        pushStay(s, Math.max(e.end, s), placeId, e.title, e.status, e.id);
        cursorPlace = placeId;
      }
      cursorT = Math.max(cursorT, e.end);
    }
    pushStay(
      cursorT,
      end + 1,
      cursorPlace,
      stranded ? 'Stranded — needs a repair' : 'Trip complete',
      stranded ? 'missed' : 'idle',
      null,
    );
    segments[t.id] = segs;
  }
  const spend = result.lines
    .filter((l) => l.amountMinor !== null)
    .map((l) => ({
      t: l.spentAt,
      travelerId: l.travelerId,
      amountMinor: l.amountMinor!,
      chargeId: l.chargeId,
      title: l.title,
    }))
    .sort(
      (a, b) =>
        a.t - b.t ||
        a.travelerId.localeCompare(b.travelerId) ||
        a.chargeId.localeCompare(b.chargeId),
    );
  const unknownSpend: Record<string, number> = {};
  for (const l of result.lines)
    if (l.amountMinor === null) unknownSpend[l.travelerId] = (unknownSpend[l.travelerId] ?? 0) + 1;
  return {
    start,
    end,
    zone: plan.zone,
    currency: plan.currency,
    travelers: plan.travelers.map((t) => ({
      id: t.id,
      name: t.name,
      color: t.color,
      withdrawn: result.withdrawn.includes(t.id),
    })),
    segments,
    spend,
    fixed: live.filter((e) => e.fixed).sort((a, b) => a.start - b.start),
    events: live,
    unknownSpend,
  };
}

export interface TravelerScene {
  readonly id: string;
  readonly lngLat: LngLat;
  readonly heading: number;
  readonly moving: boolean;
  readonly mode?: Mode;
  readonly eventId: string | null;
  readonly title: string;
  readonly status: Segment['status'];
  readonly estimate: boolean;
  readonly progress: number;
  readonly spentMinor: number;
  /** Key shared by travelers in the same place/vehicle, for grouping markers. */
  readonly groupKey: string;
}

export interface Scene {
  readonly t: number;
  readonly travelers: readonly TravelerScene[];
  readonly groupSpentMinor: number;
  readonly nextFixed: { readonly event: ScheduledEvent; readonly minutesUntil: number } | null;
}

function segmentAt(segs: readonly Segment[], t: number): Segment | undefined {
  let lo = 0;
  let hi = segs.length - 1;
  if (hi < 0) return undefined;
  if (t < segs[0]!.t0) return segs[0];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = segs[mid]!;
    if (t < s.t0) hi = mid - 1;
    else if (t >= s.t1) lo = mid + 1;
    else return s;
  }
  return segs[Math.min(segs.length - 1, Math.max(0, hi))];
}

export function spentBy(index: PlaybackIndex, travelerId: string, t: number): number {
  let total = 0;
  for (const s of index.spend) {
    if (s.t > t) break;
    if (s.travelerId === travelerId) total += s.amountMinor;
  }
  return total;
}

export function sceneAt(plan: PlanDocument, index: PlaybackIndex, t: number): Scene {
  const travelers: TravelerScene[] = [];
  let groupSpent = 0;
  for (const tr of index.travelers) {
    const seg = segmentAt(index.segments[tr.id] ?? [], t);
    if (!seg) continue;
    let lngLat: LngLat = placeCoord(plan, seg.placeId) ?? [0, 0];
    let heading = 0;
    let progress = 0;
    if (seg.kind === 'move' && seg.path) {
      progress = Math.max(0, Math.min(1, (t - seg.t0) / Math.max(1, seg.t1 - seg.t0)));
      const p = along(seg.path, progress);
      lngLat = p.lngLat;
      heading = p.heading;
    } else if (seg.t1 > seg.t0) {
      progress = Math.max(0, Math.min(1, (t - seg.t0) / (seg.t1 - seg.t0)));
    }
    const spentMinor = tr.withdrawn ? 0 : spentBy(index, tr.id, t);
    groupSpent += spentMinor;
    travelers.push({
      id: tr.id,
      lngLat,
      heading,
      moving: seg.kind === 'move',
      mode: seg.mode,
      eventId: seg.eventId,
      title: seg.title,
      status: seg.status,
      estimate: seg.estimate,
      progress,
      spentMinor,
      groupKey:
        seg.kind === 'move'
          ? `move:${seg.eventId}`
          : `stay:${seg.placeId}:${seg.eventId ?? 'idle'}`,
    });
  }
  const upcoming = index.fixed.find((e) => e.start >= t);
  return {
    t,
    travelers,
    groupSpentMinor: groupSpent,
    nextFixed: upcoming
      ? { event: upcoming, minutesUntil: Math.round((upcoming.start - t) / 60000) }
      : null,
  };
}

/** Events active at time t (half-open), for timeline/itinerary highlighting. */
export function activeEvents(index: PlaybackIndex, t: number): ScheduledEvent[] {
  return index.events.filter((e) => e.start <= t && t < Math.max(e.end, e.start + 1));
}
