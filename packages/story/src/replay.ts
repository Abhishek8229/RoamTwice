import type { EngineResult, LngLat, Mode, PlanDocument } from '@roamtwice/domain';
import { haversine } from '@roamtwice/simulation';

/**
 * Route replay (F11). The traveler's legs in chronological order, each labelled `recorded` (a
 * check-in shows the traveler actually made it) or `planned` (only the plan says so). Private
 * places (homes) never appear: legs that start or end at one, or pass near one, are dropped.
 */
export type SegmentBasis = 'recorded' | 'planned';

export interface ReplaySegment {
  /** Plan event ID of the movement. */
  readonly id: string;
  readonly mode: Mode;
  readonly coordinates: readonly LngLat[];
  readonly color: string;
  /** Path shape is approximate (not derived from OpenStreetMap). */
  readonly estimate: boolean;
  readonly basis: SegmentBasis;
  /** Human-readable label, e.g. "Train to Jaipur Junction (planned)". */
  readonly label: string;
}

export interface ReplayStop {
  readonly id: string;
  readonly name: string;
  readonly lngLat: LngLat;
  readonly basis: SegmentBasis;
}

export interface ReplayActual {
  readonly type: string;
  readonly eventId: string | null;
  readonly travelerId: string;
}

/** Legs passing within this distance of a private place are dropped entirely. */
export const PRIVATE_RADIUS_M = 500;

const MODE_COLOR: Record<string, string> = {
  train: '#ffc145',
  walk: '#e6ebf6',
  bus: '#5aa9ff',
};
const MODE_LABEL: Record<Mode, string> = {
  train: 'Train',
  bus: 'Bus',
  walk: 'Walk',
  car: 'Drive',
  cab: 'Cab',
  auto: 'Auto',
  metro: 'Metro',
  flight: 'Flight',
};

export function modeColor(mode: string | undefined): string {
  return (mode && MODE_COLOR[mode]) || '#4ad6a7';
}

export function basisLabel(b: SegmentBasis): string {
  return b === 'recorded' ? 'recorded' : 'planned';
}

export function segmentLabel(mode: string | undefined, to: string, basis: SegmentBasis): string {
  const m = (mode && MODE_LABEL[mode as Mode]) || 'Travel';
  return `${m} to ${to} (${basisLabel(basis)})`;
}

export function buildReplay(input: {
  readonly doc: PlanDocument;
  readonly result: EngineResult;
  readonly travelerId: string;
  readonly actuals: readonly ReplayActual[];
}): { segments: ReplaySegment[]; stops: ReplayStop[]; meters: number } {
  const { doc, result, travelerId } = input;
  const places = new Map(doc.places.map((p) => [p.id, p]));
  const privatePts = doc.places.filter((p) => p.private).map((p) => p.lngLat);
  const isPrivate = (id: string | undefined) => !!id && !!places.get(id)?.private;
  const nearPrivate = (c: LngLat) => privatePts.some((h) => haversine(h, c) < PRIVATE_RADIUS_M);
  const mine = result.events
    .filter((e) => e.attendees.includes(travelerId) && e.status === 'scheduled')
    .slice()
    .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const own = input.actuals.filter((a) => a.travelerId === travelerId);
  const checkedIn = new Set(own.filter((a) => a.type === 'checkin').map((a) => a.eventId));
  const skippedIds = new Set(own.filter((a) => a.type === 'skip').map((a) => a.eventId));
  const recordedPlace = (placeId: string, after: number) =>
    mine.some((x) => x.placeId === placeId && x.start >= after && checkedIn.has(x.id));

  const segments: ReplaySegment[] = [];
  let meters = 0;
  for (const e of mine) {
    if (!e.routeId) continue;
    const r = doc.routes.find((x) => x.id === e.routeId);
    if (!r || r.coordinates.length < 2) continue;
    for (let i = 1; i < r.coordinates.length; i++)
      meters += haversine(r.coordinates[i - 1]!, r.coordinates[i]!);
    if (isPrivate(e.fromPlaceId) || isPrivate(e.toPlaceId)) continue;
    if (r.coordinates.some(nearPrivate)) continue;
    const recorded =
      !skippedIds.has(e.id) &&
      (checkedIn.has(e.id) || (!!e.toPlaceId && recordedPlace(e.toPlaceId, e.start)));
    const basis: SegmentBasis = recorded ? 'recorded' : 'planned';
    const to = (e.toPlaceId && places.get(e.toPlaceId)?.name) || 'next stop';
    segments.push({
      id: e.id,
      mode: r.mode,
      coordinates: r.coordinates,
      color: modeColor(r.mode),
      estimate: r.geometrySource !== 'osm',
      basis,
      label: segmentLabel(r.mode, to, basis),
    });
  }

  const stops: ReplayStop[] = [];
  const seen = new Set<string>();
  for (const e of mine) {
    for (const id of [e.fromPlaceId, e.placeId, e.toPlaceId]) {
      if (!id || seen.has(id)) continue;
      const p = places.get(id);
      if (!p || p.private || nearPrivate(p.lngLat)) continue;
      seen.add(id);
      stops.push({
        id,
        name: p.name,
        lngLat: p.lngLat,
        basis: recordedPlace(id, -Infinity) ? 'recorded' : 'planned',
      });
    }
  }
  return { segments, stops, meters };
}

// ---------- Geometry (pure, shared by preview, video and tests) ----------

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * Fit points into a box with a local equirectangular projection (longitude scaled by the cosine
 * of the mid latitude so shapes are not stretched), uniform scale, centred. North is up.
 */
export function projector(points: readonly LngLat[], box: Box): (c: LngLat) => [number, number] {
  if (!points.length) return () => [box.x + box.w / 2, box.y + box.h / 2];
  let minLng = Infinity;
  let maxLng = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of points) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  const kx = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const spanX = Math.max(1e-6, (maxLng - minLng) * kx);
  const spanY = Math.max(1e-6, maxLat - minLat);
  // A single point or a tiny cluster should not be blown up to fill the frame.
  const k = Math.min(box.w / spanX, box.h / spanY, box.w / 0.002);
  const offX = box.x + (box.w - spanX * k) / 2;
  const offY = box.y + (box.h - spanY * k) / 2;
  return ([lng, lat]) => [offX + (lng - minLng) * kx * k, offY + (maxLat - lat) * k];
}

export function pathLength(pts: readonly (readonly [number, number])[]): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++)
    d += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  return d;
}

/** The first `t` (0..1) of a polyline by length, ending at an interpolated point. */
export function partialPath(
  pts: readonly (readonly [number, number])[],
  t: number,
): [number, number][] {
  if (pts.length === 0 || t <= 0) return [];
  if (t >= 1 || pts.length === 1) return pts.map((p) => [p[0], p[1]]);
  const target = pathLength(pts) * t;
  const out: [number, number][] = [[pts[0]![0], pts[0]![1]]];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (acc + d >= target) {
      const f = d > 0 ? (target - acc) / d : 0;
      out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
      return out;
    }
    acc += d;
    out.push([b[0], b[1]]);
  }
  return out;
}

export interface ReplayFrame {
  /** Per segment, the fraction drawn (0..1). */
  readonly shares: readonly number[];
  /** Index of the segment being drawn, or null when the replay is complete. */
  readonly active: number | null;
}

/**
 * Replay state at overall progress `p` (0..1). Each leg gets an equal share of the time so
 * short city rides are not lost next to a long train ride.
 */
export function replayFrame(count: number, p: number): ReplayFrame {
  const prog = Math.min(1, Math.max(0, p));
  const shares = Array.from({ length: count }, (_, i) =>
    Math.max(0, Math.min(1, prog * count - i)),
  );
  const active = prog >= 1 || count === 0 ? null : Math.min(count - 1, Math.floor(prog * count));
  return { shares, active };
}

/** Overall replay progress for a slide-local time (0..1). Reduced motion shows the final state. */
export function replayProgress(local: number, reducedMotion: boolean): number {
  if (reducedMotion) return 1;
  const x = Math.min(1, Math.max(0, local / 0.8));
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
}
