import type { LngLat } from '@roamtwice/domain';

const R = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

/** Unwrap a longitude delta so paths crossing the antimeridian take the short way. */
export function lngDelta(a: number, b: number): number {
  let d = b - a;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

export function haversine(a: LngLat, b: LngLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLng = rad(lngDelta(a[0], b[0]));
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Initial bearing in degrees clockwise from north, normalised to [0, 360). */
export function bearing(a: LngLat, b: LngLat): number {
  const φ1 = rad(a[1]);
  const φ2 = rad(b[1]);
  const Δλ = rad(lngDelta(a[0], b[0]));
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

export function normaliseLng(lng: number): number {
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

export interface Polyline {
  readonly coords: readonly LngLat[];
  /** Cumulative metres at each vertex. */
  readonly cum: readonly number[];
  readonly length: number;
}

/** Build a polyline, dropping duplicate consecutive points. */
export function polyline(coords: readonly LngLat[]): Polyline {
  const clean: LngLat[] = [];
  for (const c of coords) {
    const last = clean[clean.length - 1];
    if (!last || last[0] !== c[0] || last[1] !== c[1]) clean.push(c);
  }
  if (clean.length === 1) clean.push(clean[0]!);
  const cum = [0];
  for (let i = 1; i < clean.length; i++)
    cum.push(cum[i - 1]! + haversine(clean[i - 1]!, clean[i]!));
  return { coords: clean, cum, length: cum[cum.length - 1]! };
}

/** Position and heading at a fraction (0–1) of the path's length. Zero-length paths stay put. */
export function along(p: Polyline, fraction: number): { lngLat: LngLat; heading: number } {
  const f = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  if (p.length === 0) return { lngLat: p.coords[0]!, heading: 0 };
  const target = f * p.length;
  let lo = 0;
  let hi = p.cum.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (p.cum[mid]! <= target) lo = mid;
    else hi = mid;
  }
  const a = p.coords[lo]!;
  const b = p.coords[hi]!;
  const seg = p.cum[hi]! - p.cum[lo]!;
  const t = seg === 0 ? 0 : (target - p.cum[lo]!) / seg;
  const lng = normaliseLng(a[0] + lngDelta(a[0], b[0]) * t);
  const lat = a[1] + (b[1] - a[1]) * t;
  return { lngLat: [lng, lat], heading: bearing(a, b) };
}

/** Great-circle arc for schematic flight paths (clearly labelled as schematic by callers). */
export function greatCircle(a: LngLat, b: LngLat, steps = 64): LngLat[] {
  const φ1 = rad(a[1]);
  const λ1 = rad(a[0]);
  const φ2 = rad(b[1]);
  const λ2 = rad(b[0]);
  const d = haversine(a, b) / R;
  if (d === 0) return [a, b];
  const out: LngLat[] = [];
  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
    const y = A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
    const z = A * Math.sin(φ1) + B * Math.sin(φ2);
    out.push([deg(Math.atan2(y, x)), deg(Math.atan2(z, Math.sqrt(x * x + y * y)))]);
  }
  return out;
}
