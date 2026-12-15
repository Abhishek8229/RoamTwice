import { describe, expect, it } from 'vitest';
import { evaluate, type LngLat, type PlanDocument } from '@roamtwice/domain';
import { haversine } from '@roamtwice/simulation';
import { JAIPUR_PLAN as plan, JAIPUR_PRIVATE as priv } from '@roamtwice/fixtures';
import {
  applyStoryEdits,
  buildRecap,
  buildReplay,
  cropRect,
  drawFrame,
  normalizeCrop,
  partialPath,
  pathLength,
  PRIVATE_RADIUS_M,
  projector,
  replayFrame,
  replayProgress,
  sceneTimeline,
  type ActualRecord,
  type Story,
  withoutLegacyRoute,
} from '../src';
import { hashCalls, recordingCtx } from './helpers';

const result = evaluate(plan, priv);
const FPS = 30;
const opts = (w = 540, h = 960) => ({ width: w, height: h, fps: FPS, fontFamily: 'Noto Sans' });
const HOME = plan.places.find((p) => p.private)!;

function story(travelerId = 'guest-1', actuals: ActualRecord[] = []): Story {
  return buildRecap({
    doc: plan,
    result,
    travelerId,
    actuals,
    photos: [{ id: 'p1', caption: 'Amber at dusk' }],
  });
}

function frameCalls(s: Story, f: number, o: Parameters<typeof drawFrame>[3] = opts()) {
  const r = recordingCtx();
  drawFrame(r.ctx, s, f, o);
  return r.calls;
}

/** Frame at `local` (0..1) through the given scene. */
function at(s: Story, id: string, local: number): number {
  const sc = sceneTimeline(s, FPS).find((x) => x.id === id)!;
  return sc.start + Math.floor(sc.frames * local);
}

describe('crop math', () => {
  it('keeps the frame aspect, stays inside the photo and centres on the focal point', () => {
    // 4:3 landscape photo into the 9:16 video's photo box (W x 0.7H).
    const r = cropRect(4000, 3000, 1080, 1344, { x: 0.5, y: 0.5, zoom: 1 });
    expect(r.sh).toBe(3000);
    expect(r.sw).toBeCloseTo(3000 * (1080 / 1344), 6);
    expect(r.sx + r.sw / 2).toBeCloseTo(2000, 6);
    expect(r.sy).toBe(0);
    // Focal point at the left edge clamps to the edge instead of showing empty space.
    expect(cropRect(4000, 3000, 1080, 1344, { x: 0, y: 0.5, zoom: 1 }).sx).toBe(0);
    const right = cropRect(4000, 3000, 1080, 1344, { x: 1, y: 0.5, zoom: 1 });
    expect(right.sx + right.sw).toBeCloseTo(4000, 6);
    // Zoom 2 halves both sides around the focal point.
    const z = cropRect(4000, 3000, 1080, 1344, { x: 0.25, y: 0.75, zoom: 2 });
    expect(z.sh).toBe(1500);
    expect(z.sx + z.sw / 2).toBeCloseTo(1000, 6);
    expect(z.sy + z.sh / 2).toBeCloseTo(2250, 6);
  });

  it('never distorts or leaves the image for any valid crop (sweep)', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) as number;
    for (let i = 0; i < 500; i++) {
      const iw = 100 + Math.floor(rnd() * 5000);
      const ih = 100 + Math.floor(rnd() * 5000);
      const c = { x: rnd(), y: rnd(), zoom: 1 + rnd() * 2 };
      const r = cropRect(iw, ih, 720, 896, c, 1 + rnd() * 0.06);
      expect(r.sw / r.sh).toBeCloseTo(720 / 896, 6);
      expect(r.sx).toBeGreaterThanOrEqual(0);
      expect(r.sy).toBeGreaterThanOrEqual(0);
      expect(r.sx + r.sw).toBeLessThanOrEqual(iw + 1e-6);
      expect(r.sy + r.sh).toBeLessThanOrEqual(ih + 1e-6);
    }
  });

  it('normalises stored crops: clamps, rounds and replaces non-numbers', () => {
    expect(normalizeCrop({ x: -1, y: 2, zoom: 9 })).toEqual({ x: 0, y: 1, zoom: 3 });
    expect(normalizeCrop({ x: Number.NaN, y: 0.12345, zoom: 0.5 })).toEqual({
      x: 0.5,
      y: 0.123,
      zoom: 1,
    });
    expect(normalizeCrop(undefined)).toEqual({ x: 0.5, y: 0.5, zoom: 1 });
  });

  it('applies the same crop in the 540x960 preview and the 720x1280 video', () => {
    const s0 = story();
    const s = applyStoryEdits(s0, {
      order: s0.slides.map((x) => x.id),
      slides: [
        { id: 'photo-p1', include: true, caption: 'Amber', crop: { x: 0.2, y: 0.6, zoom: 1.8 } },
      ],
    });
    const images = { p1: { width: 3000, height: 2000, image: {} } };
    const f = at(s, 'photo-p1', 0.5);
    const src = (w: number, h: number, reducedMotion = false) =>
      frameCalls(s, f, { ...opts(w, h), images, reducedMotion })
        .find((c) => c.startsWith('image '))!
        .split(' ')[1]!
        .split(',')
        .slice(0, 4);
    expect(src(540, 960)).toEqual(src(720, 1280));
    expect(src(540, 960)).toEqual(src(1080, 1920));
    // Reduced motion: no push-in, so the source rectangle is exactly the stored crop.
    const r = cropRect(3000, 2000, 720, 1280 * 0.7, { x: 0.2, y: 0.6, zoom: 1.8 });
    expect(src(720, 1280, true)).toEqual([r.sx, r.sy, r.sw, r.sh].map((v) => v.toFixed(2)));
  });
});

describe('story edits', () => {
  it('reorders, ignores unknown or duplicate IDs and keeps every scene', () => {
    const s = story();
    const ids = s.slides.map((x) => x.id);
    const e = applyStoryEdits(s, { order: ['stats', 'nope', 'stats', 'title'], slides: [] });
    expect(e.slides.map((x) => x.id)).toEqual([
      'stats',
      'title',
      ...ids.filter((i) => i !== 'stats' && i !== 'title'),
    ]);
  });

  it('stores crops only on photo scenes, clamped; null resets; presentation is kept', () => {
    const s = story();
    const e = applyStoryEdits(s, {
      order: [],
      slides: [
        { id: 'photo-p1', include: true, caption: 'Hi', crop: { x: 0.9, y: 0.1, zoom: 2 } },
        { id: 'route', include: true, caption: 'Our route', crop: { x: 0.1, y: 0.1, zoom: 2 } },
      ],
      presentation: { reducedMotion: true },
    });
    expect(e.slides.find((x) => x.id === 'photo-p1')!.crop).toEqual({ x: 0.9, y: 0.1, zoom: 2 });
    expect(e.slides.find((x) => x.id === 'route')!.crop).toBeUndefined();
    expect(e.slides.find((x) => x.id === 'route')!.caption).toBe('Our route');
    expect(e.presentation).toEqual({ reducedMotion: true });
    const reset = applyStoryEdits(e, {
      order: [],
      slides: [{ id: 'photo-p1', include: true, caption: 'Hi', crop: null }],
    });
    expect('crop' in reset.slides.find((x) => x.id === 'photo-p1')!).toBe(false);
    expect(reset.presentation).toEqual({ reducedMotion: true });
  });
});

describe('route replay geometry', () => {
  it('projects north-up into the box with undistorted proportions', () => {
    const pts: LngLat[] = [
      [75.8, 26.9],
      [75.9, 27.0],
    ];
    const box = { x: 10, y: 20, w: 400, h: 400 };
    const p = projector(pts, box);
    const [a, b] = [p(pts[0]!), p(pts[1]!)];
    for (const [x, y] of [a, b]) {
      expect(x).toBeGreaterThanOrEqual(10 - 1e-9);
      expect(x).toBeLessThanOrEqual(410 + 1e-9);
      expect(y).toBeGreaterThanOrEqual(20 - 1e-9);
      expect(y).toBeLessThanOrEqual(420 + 1e-9);
    }
    expect(b[1]).toBeLessThan(a[1]); // further north = higher up
    // 0.1 deg of longitude at ~27N is cos(27deg) as long as 0.1 deg of latitude.
    expect((b[0] - a[0]) / (a[1] - b[1])).toBeCloseTo(Math.cos((26.95 * Math.PI) / 180), 6);
  });

  it('draws a polyline prefix by length, ending on an interpolated point', () => {
    const pts: [number, number][] = [
      [0, 0],
      [10, 0],
      [10, 10],
    ];
    expect(partialPath(pts, 0)).toEqual([]);
    expect(partialPath(pts, 1)).toEqual(pts);
    const half = partialPath(pts, 0.5);
    expect(half).toEqual([
      [0, 0],
      [10, 0],
    ]);
    const q = partialPath(pts, 0.75);
    expect(q[q.length - 1]).toEqual([10, 5]);
    expect(pathLength(q)).toBeCloseTo(15, 9);
  });

  it('gives each leg an equal share of time and finishes at 80% of the scene', () => {
    expect(replayFrame(4, 0.5)).toEqual({ shares: [1, 1, 0, 0], active: 2 });
    expect(replayFrame(4, 0.6).shares[2]).toBeCloseTo(0.4, 9);
    expect(replayFrame(4, 1)).toEqual({ shares: [1, 1, 1, 1], active: null });
    expect(replayProgress(0, false)).toBe(0);
    expect(replayProgress(0.8, false)).toBe(1);
    expect(replayProgress(0.95, false)).toBe(1);
    expect(replayProgress(0, true)).toBe(1);
    let prev = -1;
    for (let l = 0; l <= 1; l += 0.01) {
      const v = replayProgress(l, false);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});

describe('route replay: recorded vs planned legs', () => {
  it('labels every leg planned when nothing was recorded', () => {
    const r = buildReplay({ doc: plan, result, travelerId: 'guest-1', actuals: [] });
    expect(r.segments.length).toBeGreaterThan(3);
    expect(r.segments.every((s) => s.basis === 'planned' && s.label.endsWith('(planned)'))).toBe(
      true,
    );
    expect(r.segments.find((s) => s.id === 'cab-hawa')!.label).toBe('Cab to Hawa Mahal (planned)');
  });

  it('marks a leg recorded from a check-in on it or at its destination; a skip overrides', () => {
    const actuals: ActualRecord[] = [
      {
        type: 'checkin',
        eventId: 'hawa-mahal',
        travelerId: 'guest-1',
        observedAt: '2027-02-14T05:05:00Z',
      },
      {
        type: 'checkin',
        eventId: 'walk-bazaar',
        travelerId: 'guest-1',
        observedAt: '2027-02-14T09:00:00Z',
      },
      {
        type: 'checkin',
        eventId: 'cab-old-city',
        travelerId: 'guest-1',
        observedAt: '2027-02-14T07:00:00Z',
      },
      {
        type: 'skip',
        eventId: 'cab-old-city',
        travelerId: 'guest-1',
        observedAt: '2027-02-14T07:01:00Z',
      },
      // Someone else's check-in never counts for this traveler.
      {
        type: 'checkin',
        eventId: 'sat-amber',
        travelerId: 'guest-2',
        observedAt: '2027-02-13T08:00:00Z',
      },
    ];
    const r = buildReplay({ doc: plan, result, travelerId: 'guest-1', actuals });
    const by = (id: string) => r.segments.find((s) => s.id === id)!;
    expect(by('cab-hawa')).toMatchObject({
      basis: 'recorded',
      label: 'Cab to Hawa Mahal (recorded)',
    });
    expect(by('walk-bazaar').basis).toBe('recorded');
    expect(by('cab-old-city').basis).toBe('planned');
    expect(by('sat-cab-amber').basis).toBe('planned');
    expect(r.stops.find((s) => s.id === 'hawa-mahal')!.basis).toBe('recorded');
  });

  it('draws recorded legs solid and planned legs dashed, with a legend and leg label', () => {
    const s = story('guest-1', [
      {
        type: 'checkin',
        eventId: 'hawa-mahal',
        travelerId: 'guest-1',
        observedAt: '2027-02-14T05:05:00Z',
      },
    ]);
    const route = s.slides.find((x) => x.kind === 'route')!;
    const recorded = route.lines!.filter((l) => l.basis === 'recorded');
    expect(recorded).toHaveLength(1);
    const calls = frameCalls(s, at(s, 'route', 0.85));
    // Recorded legs: solid, 8px * u. Planned legs: dashed, 6px * u (u = 0.5). One legend swatch each.
    let dash = '';
    const strokes: { width: string; dashed: boolean }[] = [];
    for (const c of calls) {
      if (c.startsWith('dash')) dash = c.slice(4).trim();
      if (c.startsWith('stroke ')) strokes.push({ width: c.split(' ')[2]!, dashed: dash !== '' });
    }
    const planned = route.lines!.length - recorded.length;
    expect(strokes.filter((x) => x.width === '4.00')).toEqual(
      Array.from({ length: recorded.length + 1 }, () => ({ width: '4.00', dashed: false })),
    );
    expect(strokes.filter((x) => x.width === '3.00')).toEqual(
      Array.from({ length: planned + 1 }, () => ({ width: '3.00', dashed: true })),
    );
    expect(calls).toContain('text Recorded 75.00,620.80');
    expect(calls.some((c) => c.startsWith('text Planned, not recorded'))).toBe(true);
    expect(calls.some((c) => c.startsWith('text 1 of '))).toBe(true);
    // While animating, the current leg's label (with its basis) is shown.
    const mid = frameCalls(s, at(s, 'route', 0.3));
    expect(mid.some((c) => /^text .+ \((planned|recorded)\) /.test(c))).toBe(true);
  });
});

describe('privacy: private places never appear in the replay', () => {
  const near = (c: LngLat) => haversine(HOME.lngLat, c) < PRIVATE_RADIUS_M;

  it('drops legs to or from a home and the home itself (traveler who starts at home)', () => {
    expect(plan.travelers.find((t) => t.id === 'guest-5')!.originPlaceId).toBe(HOME.id);
    const s = story('guest-5');
    const route = s.slides.find((x) => x.kind === 'route')!;
    expect(route.include).toBe(true);
    expect(route.lines!.length).toBeGreaterThan(0);
    expect(route.lines!.flatMap((l) => l.coordinates).some(near)).toBe(false);
    expect(route.stops!.some((p) => p.id === HOME.id || near(p.lngLat))).toBe(false);
    const json = JSON.stringify(s);
    expect(json).not.toContain(HOME.name);
    expect(json).not.toContain(String(HOME.lngLat[0]));
    expect(json).not.toContain(String(HOME.lngLat[1]));
    // The home leg exists in the plan, so it was removed rather than never there.
    const all = result.events.filter((e) => e.attendees.includes('guest-5') && e.routeId);
    expect(all.some((e) => e.fromPlaceId === HOME.id || e.toPlaceId === HOME.id)).toBe(true);
  });

  it('drops a non-private leg whose path passes near a home', () => {
    const doc: PlanDocument = {
      ...plan,
      routes: plan.routes.map((r) =>
        r.id === 'r-stay-hawa'
          ? {
              ...r,
              coordinates: [
                r.coordinates[0]!,
                [HOME.lngLat[0] + 0.001, HOME.lngLat[1]],
                r.coordinates.at(-1)!,
              ],
            }
          : r,
      ),
    };
    const r = buildReplay({ doc, result, travelerId: 'guest-1', actuals: [] });
    expect(r.segments.some((x) => x.id === 'cab-hawa')).toBe(false);
    expect(r.segments.flatMap((x) => x.coordinates).some(near)).toBe(false);
  });
});

describe('privacy: stories saved before the replay filter', () => {
  it('stories saved before the privacy filter never draw their unfiltered legs', () => {
    const home: LngLat = HOME.lngLat;
    const s = story('guest-1');
    // A legacy route scene: legs without a basis, one of them starting at the home.
    const legacy: Story = {
      ...s,
      slides: s.slides.map((x) =>
        x.kind === 'route'
          ? {
              ...x,
              stops: undefined,
              lines: [
                { coordinates: [home, [75.7935, 26.9302]], color: '#4ad6a7', estimate: true },
              ],
            }
          : x,
      ),
    };
    const clean = withoutLegacyRoute(legacy);
    const route = clean.slides.find((x) => x.kind === 'route')!;
    expect(route.lines).toEqual([]);
    expect(route.include).toBe(false);
    expect(JSON.stringify(clean)).not.toContain(String(home[0]));
    // Edits go through the same filter, and the renderer skips such legs even if handed one.
    const edited = applyStoryEdits(legacy, { order: [], slides: [] });
    expect(JSON.stringify(edited)).not.toContain(String(home[0]));
    const calls = frameCalls(legacy, at(legacy, 'route', 0.9));
    expect(calls.filter((c) => c.startsWith('stroke '))).toHaveLength(2); // legend swatches only
  });
});

describe('deterministic frames', () => {
  it('same input gives identical frame hashes, built and drawn independently', () => {
    const a = story('guest-1');
    const b = story('guest-1');
    const images = { p1: { width: 1600, height: 1200, image: {} } };
    const frames = [
      0,
      at(a, 'route', 0.1),
      at(a, 'route', 0.5),
      at(a, 'stats', 0.3),
      at(a, 'photo-p1', 0.5),
      sceneTimeline(a, FPS).reduce((n, x) => n + x.frames, 0) - 1,
    ];
    const ha = frames.map((f) => hashCalls(frameCalls(a, f, { ...opts(), images })));
    const hb = frames.map((f) => hashCalls(frameCalls(b, f, { ...opts(), images })));
    expect(ha).toEqual(hb);
    expect(new Set(ha).size).toBe(frames.length);
  });

  it('reduced motion shows the final replay on every frame with no moving marker', () => {
    const s = story('guest-1');
    const early = frameCalls(s, at(s, 'route', 0.1), { ...opts(), reducedMotion: true });
    const late = frameCalls(s, at(s, 'route', 0.7), { ...opts(), reducedMotion: true });
    expect(hashCalls(early)).toBe(hashCalls(late));
    // Identical to the animated replay once it has finished (before the fade-out).
    expect(hashCalls(early)).toBe(hashCalls(frameCalls(s, at(s, 'route', 0.85))));
    // No head marker (radius 12 * u) is drawn.
    expect(early.some((c) => c.startsWith('arc ') && c.endsWith(',6.00'))).toBe(false);
    const moving = frameCalls(s, at(s, 'route', 0.3));
    expect(moving.some((c) => c.startsWith('arc ') && c.endsWith(',6.00'))).toBe(true);
  });

  it("the owner's stored reduced-motion choice renders like the viewer preference", () => {
    const s = story('guest-1');
    const stored: Story = { ...s, presentation: { reducedMotion: true } };
    for (const f of [5, at(s, 'route', 0.2), at(s, 'highlights', 0.1)])
      expect(hashCalls(frameCalls(stored, f))).toBe(
        hashCalls(frameCalls(s, f, { ...opts(), reducedMotion: true })),
      );
  });
});
