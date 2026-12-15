import type { LngLat } from '@roamtwice/domain';
import { cropRect } from './crop';
import type { Slide, Story } from './recap';
import { partialPath, projector, replayFrame, replayProgress } from './replay';

/**
 * Deterministic frame renderer. Frame N is a pure function of (story, N, size, fps), so the
 * browser preview and the server-side video are identical and any frame can be re-rendered.
 * Works against the common subset of the Canvas 2D API (browser canvas and @napi-rs/canvas).
 */
export interface Ctx2D {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  font: string;
  textAlign: string;
  textBaseline: string;
  globalAlpha: number;
  fillRect(x: number, y: number, w: number, h: number): void;
  fillText(t: string, x: number, y: number, maxWidth?: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, a0: number, a1: number): void;
  stroke(): void;
  fill(): void;
  save(): void;
  restore(): void;
  setLineDash(d: number[]): void;
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): { addColorStop(o: number, c: string): void };
  measureText(t: string): { width: number };
  drawImage(img: unknown, x: number, y: number, w: number, h: number): void;
  drawImage(
    img: unknown,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
}

export interface RenderOptions {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly fontFamily: string;
  readonly reducedMotion?: boolean;
  readonly images?: Readonly<Record<string, { width: number; height: number; image: unknown }>>;
}

const ease = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);

export function locate(
  story: Story,
  frame: number,
  fps: number,
): { slide: Slide; local: number; index: number } | null {
  let f = frame;
  const included = story.slides.filter((s) => s.include);
  for (let i = 0; i < included.length; i++) {
    const s = included[i]!;
    const n = Math.round(story.durationsSec[s.kind] * fps);
    if (f < n) return { slide: s, local: f / n, index: i };
    f -= n;
  }
  return null;
}

/** Start frame and length of every included scene, in playback order (for seeking and captions). */
export function sceneTimeline(
  story: Story,
  fps: number,
): { id: string; start: number; frames: number }[] {
  let start = 0;
  return story.slides
    .filter((s) => s.include)
    .map((s) => {
      const frames = Math.round(story.durationsSec[s.kind] * fps);
      const out = { id: s.id, start, frames };
      start += frames;
      return out;
    });
}

/** Whether a story should be presented without motion (viewer preference or owner's choice). */
export function isReducedMotion(story: Story, viewerPrefersReduced = false): boolean {
  return viewerPrefersReduced || story.presentation?.reducedMotion === true;
}

function wrap(ctx: Ctx2D, text: string, x: number, y: number, maxW: number, lineH: number): number {
  const words = text.split(/\s+/);
  let line = '';
  let yy = y;
  for (const w of words) {
    const t = line ? `${line} ${w}` : w;
    if (ctx.measureText(t).width > maxW && line) {
      ctx.fillText(line, x, yy);
      line = w;
      yy += lineH;
    } else line = t;
  }
  if (line) ctx.fillText(line, x, yy);
  return yy + lineH;
}

export function drawFrame(ctx: Ctx2D, story: Story, frame: number, o: RenderOptions): void {
  const { width: W, height: H } = o;
  const at = locate(story, frame, o.fps);
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0b1222');
  bg.addColorStop(1, '#1b2744');
  ctx.globalAlpha = 1;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);
  if (!at) return;
  const { slide, local } = at;
  const reduced = isReducedMotion(story, o.reducedMotion);
  const p = reduced ? 1 : ease(local * 2.2); // entrance animation over the first ~45%
  const fade = reduced ? 1 : Math.min(1, local * 6, (1 - local) * 8);
  const u = W / 1080;
  ctx.save();
  ctx.globalAlpha = Math.max(0, fade);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  // Brand mark
  ctx.fillStyle = '#ff6b4a';
  ctx.font = `bold ${28 * u}px ${o.fontFamily}`;
  ctx.fillText('RoamTwice', 72 * u, 110 * u);
  ctx.fillStyle = '#9aa8c9';
  ctx.font = `${24 * u}px ${o.fontFamily}`;
  ctx.fillText(story.title.replace(' (sample)', ''), 72 * u, 150 * u, W - 144 * u);

  const slideY = (1 - p) * 60 * u;
  switch (slide.kind) {
    case 'title': {
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${110 * u}px ${o.fontFamily}`;
      const y = wrap(
        ctx,
        slide.title ?? story.title,
        72 * u,
        H * 0.42 + slideY,
        W - 144 * u,
        120 * u,
      );
      ctx.fillStyle = '#ffc145';
      ctx.font = `${40 * u}px ${o.fontFamily}`;
      wrap(ctx, slide.caption, 72 * u, y + 30 * u, W - 144 * u, 52 * u);
      break;
    }
    case 'route': {
      drawReplay(ctx, slide, local, reduced, o, u);
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${64 * u}px ${o.fontFamily}`;
      wrap(ctx, slide.caption, 72 * u, H * 0.86, W - 144 * u, 72 * u);
      ctx.fillStyle = '#9aa8c9';
      ctx.font = `${24 * u}px ${o.fontFamily}`;
      ctx.fillText(
        'Route shapes © OpenStreetMap contributors, some approximate',
        72 * u,
        H * 0.95,
        W - 144 * u,
      );
      break;
    }
    case 'stats': {
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${76 * u}px ${o.fontFamily}`;
      ctx.fillText(slide.caption, 72 * u, 320 * u + slideY);
      (slide.stats ?? []).forEach((s, i) => {
        const y = 470 * u + i * 250 * u + slideY * (1 + i * 0.3);
        ctx.fillStyle = '#9aa8c9';
        ctx.font = `${34 * u}px ${o.fontFamily}`;
        ctx.fillText(`${s.label}${s.basis !== 'recorded' ? ` (${s.basis})` : ''}`, 72 * u, y);
        ctx.fillStyle = i % 2 ? '#4ad6a7' : '#ffc145';
        ctx.font = `bold ${110 * u}px ${o.fontFamily}`;
        ctx.fillText(s.value, 72 * u, y + 120 * u, W - 144 * u);
      });
      break;
    }
    case 'highlights':
    case 'planned_vs_actual': {
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${76 * u}px ${o.fontFamily}`;
      let y = wrap(ctx, slide.caption, 72 * u, 360 * u + slideY, W - 144 * u, 88 * u) + 40 * u;
      (slide.items ?? []).forEach((it, i) => {
        const show = reduced ? 1 : Math.max(0, Math.min(1, local * 4 - i * 0.5));
        ctx.globalAlpha = fade * show;
        ctx.fillStyle = '#ff6b4a';
        ctx.beginPath();
        ctx.arc(90 * u, y - 18 * u, 12 * u, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#e6ebf6';
        ctx.font = `${54 * u}px ${o.fontFamily}`;
        y = wrap(ctx, it, 130 * u, y, W - 210 * u, 66 * u) + 34 * u;
      });
      break;
    }
    case 'photo': {
      const img = slide.photoId ? o.images?.[slide.photoId] : undefined;
      if (img) {
        // The owner's crop picks the part of the photo; the push-in zooms around the same focus.
        const box = { x: 0, y: 220 * u, w: W, h: H * 0.7 };
        const r = cropRect(
          img.width,
          img.height,
          box.w,
          box.h,
          slide.crop,
          reduced ? 1 : 1 + 0.06 * local,
        );
        ctx.drawImage(img.image, r.sx, r.sy, r.sw, r.sh, box.x, box.y, box.w, box.h);
      }
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${54 * u}px ${o.fontFamily}`;
      if (slide.caption) wrap(ctx, slide.caption, 72 * u, H * 0.92, W - 144 * u, 62 * u);
      break;
    }
    case 'outro': {
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${84 * u}px ${o.fontFamily}`;
      ctx.fillText('Live your trip', W / 2, H * 0.45 + slideY);
      ctx.fillStyle = '#ffc145';
      ctx.fillText('before you take it.', W / 2, H * 0.45 + 100 * u + slideY);
      ctx.fillStyle = '#9aa8c9';
      ctx.font = `${36 * u}px ${o.fontFamily}`;
      ctx.fillText(slide.caption, W / 2, H * 0.62);
      break;
    }
  }
  ctx.restore();
}

function strokePath(ctx: Ctx2D, pts: readonly (readonly [number, number])[]): void {
  ctx.beginPath();
  pts.forEach(([x, y], j) => (j === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.stroke();
}

/**
 * Route replay scene. Legs are drawn one after another over the first 80% of the scene; recorded
 * legs are solid, planned legs dashed, with a legend and the current leg's label. Reduced motion
 * draws the final state on every frame. Geometry comes from the story only (no map tiles).
 */
function drawReplay(
  ctx: Ctx2D,
  slide: Slide,
  local: number,
  reduced: boolean,
  o: RenderOptions,
  u: number,
): void {
  const W = o.width;
  const H = o.height;
  // Legs without a basis predate the private-place filter and are never drawn.
  const lines = (slide.lines ?? []).filter((l) => l.basis);
  const stops = slide.stops ?? [];
  const box = { x: 96 * u, y: 250 * u, w: W - 192 * u, h: H * 0.48 };
  const proj = projector(
    [...lines.flatMap((l) => l.coordinates), ...stops.map((s) => s.lngLat)],
    box,
  );
  const frame = replayFrame(lines.length, replayProgress(local, reduced));
  const projected = lines.map((l) => l.coordinates.map((c: LngLat) => proj(c)));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash([]);
  // Faint outline of the whole trip, so the viewer sees where the replay is heading.
  const base = ctx.globalAlpha;
  ctx.globalAlpha = base * 0.16;
  ctx.strokeStyle = '#e6ebf6';
  ctx.lineWidth = 4 * u;
  for (const pts of projected) strokePath(ctx, pts);
  ctx.globalAlpha = base;
  let head: [number, number] | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const share = frame.shares[i]!;
    if (share <= 0) continue;
    const pts = partialPath(projected[i]!, share);
    if (pts.length < 2) continue;
    const planned = l.basis !== 'recorded';
    ctx.strokeStyle = l.color;
    ctx.lineWidth = (planned ? 6 : 8) * u;
    ctx.setLineDash(planned ? [16 * u, 12 * u] : []);
    strokePath(ctx, pts);
    if (i === frame.active) head = pts[pts.length - 1]!;
  }
  ctx.setLineDash([]);
  // Stops: filled = a recorded check-in, ring = planned only.
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3 * u;
  for (const s of stops) {
    const [x, y] = proj(s.lngLat);
    ctx.fillStyle = s.basis === 'recorded' ? '#ffffff' : '#0b1222';
    ctx.beginPath();
    ctx.arc(x, y, 7 * u, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  // Stop names, skipping any that would overlap one already placed (deterministic order).
  ctx.font = `${24 * u}px ${o.fontFamily}`;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#e6ebf6';
  const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const s of stops) {
    if (placed.length >= 6) break;
    const [x, y] = proj(s.lngLat);
    const w = ctx.measureText(s.name).width;
    const x0 = x + 14 * u + w > W - 24 * u ? x - 14 * u - w : x + 14 * u;
    const r = { x0, y0: y - 17 * u, x1: x0 + w, y1: y + 13 * u };
    if (placed.some((q) => r.x0 < q.x1 && q.x0 < r.x1 && r.y0 < q.y1 && q.y0 < r.y1)) continue;
    placed.push(r);
    ctx.fillText(s.name, x0, y + 8 * u);
  }
  if (head) {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(head[0], head[1], 12 * u, 0, Math.PI * 2);
    ctx.fill();
  }
  // Legend: what solid and dashed mean.
  const ly = box.y + box.h + 70 * u;
  ctx.strokeStyle = '#e6ebf6';
  ctx.lineWidth = 8 * u;
  strokePath(ctx, [
    [72 * u, ly - 10 * u],
    [132 * u, ly - 10 * u],
  ]);
  ctx.lineWidth = 6 * u;
  ctx.setLineDash([16 * u, 12 * u]);
  strokePath(ctx, [
    [380 * u, ly - 10 * u],
    [440 * u, ly - 10 * u],
  ]);
  ctx.setLineDash([]);
  ctx.fillStyle = '#e6ebf6';
  ctx.font = `${30 * u}px ${o.fontFamily}`;
  ctx.fillText('Recorded', 150 * u, ly);
  ctx.fillText('Planned, not recorded', 458 * u, ly, W - 530 * u);
  // The leg being drawn, or the recorded/planned summary once the replay is complete.
  const active = frame.active !== null ? lines[frame.active] : undefined;
  const text = active ? (active.label ?? '') : (slide.items?.[0] ?? '');
  if (text) {
    ctx.fillStyle = '#ffc145';
    ctx.font = `${34 * u}px ${o.fontFamily}`;
    ctx.fillText(text, 72 * u, ly + 70 * u, W - 144 * u);
  }
}
