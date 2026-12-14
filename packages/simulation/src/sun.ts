/** Approximate solar elevation in degrees (NOAA simplified). Used only for sky shading. */
export function solarElevation(epochMs: number, lng: number, lat: number): number {
  const rad = Math.PI / 180;
  const d = epochMs / 86_400_000 + 2440587.5 - 2451545.0;
  const g = (357.529 + 0.98560028 * d) * rad;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const e = (23.439 - 0.00000036 * d) * rad;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
  const lst = ((gmst * 15 + lng) * rad) % (2 * Math.PI);
  const ha = lst - ra;
  const el = Math.asin(
    Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha),
  );
  return el / rad;
}

/** 0 = night, 1 = full day, smooth through civil twilight. */
export function daylight(epochMs: number, lng: number, lat: number): number {
  const el = solarElevation(epochMs, lng, lat);
  return Math.max(0, Math.min(1, (el + 6) / 12));
}
