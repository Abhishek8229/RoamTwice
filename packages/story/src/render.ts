import type { LngLat } from '@roamtwice/domain';
import type { Slide, Story } from './recap';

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
  const p = o.reducedMotion ? 1 : ease(local * 2.2); // entrance animation over the first ~45%
  const fade = o.reducedMotion ? 1 : Math.min(1, local * 6, (1 - local) * 8);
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
      const lines = slide.lines ?? [];
      const pts = lines.flatMap((l) => l.coordinates);
      if (pts.length) {
        const box = { x: 72 * u, y: 260 * u, w: W - 144 * u, h: H * 0.58 };
        const minX = Math.min(...pts.map((q) => q[0]));
        const maxX = Math.max(...pts.map((q) => q[0]));
        const minY = Math.min(...pts.map((q) => q[1]));
        const maxY = Math.max(...pts.map((q) => q[1]));
        const k = Math.min(
          box.w / Math.max(1e-6, maxX - minX),
          box.h / Math.max(1e-6, maxY - minY),
        );
        const proj = (c: LngLat): [number, number] => [
          box.x + (c[0] - minX) * k + (box.w - (maxX - minX) * k) / 2,
          box.y + box.h - ((c[1] - minY) * k + (box.h - (maxY - minY) * k) / 2),
        ];
        const total = lines.length;
        const prog = o.reducedMotion ? 1 : ease(local * 1.25);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        lines.forEach((l, i) => {
          const share = Math.max(0, Math.min(1, prog * total - i));
          if (share <= 0) return;
          const n = Math.max(2, Math.ceil(l.coordinates.length * share));
          ctx.strokeStyle = l.color;
          ctx.lineWidth = 7 * u;
          ctx.setLineDash(l.estimate ? [14 * u, 12 * u] : []);
          ctx.beginPath();
          l.coordinates.slice(0, n).forEach((c, j) => {
            const [x, y] = proj(c);
            if (j === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          });
          ctx.stroke();
          if (share < 1) {
            const [x, y] = proj(l.coordinates[n - 1]!);
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(x, y, 12 * u, 0, Math.PI * 2);
            ctx.fill();
          }
        });
        ctx.setLineDash([]);
      }
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${64 * u}px ${o.fontFamily}`;
      wrap(ctx, slide.caption, 72 * u, H * 0.86, W - 144 * u, 72 * u);
      ctx.fillStyle = '#9aa8c9';
      ctx.font = `${24 * u}px ${o.fontFamily}`;
      ctx.fillText(
        'Dashed lines are approximate · map data © OpenStreetMap contributors',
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
        const show = o.reducedMotion ? 1 : Math.max(0, Math.min(1, local * 4 - i * 0.5));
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
        const s =
          Math.max(W / img.width, (H * 0.7) / img.height) *
          (o.reducedMotion ? 1 : 1 + 0.06 * local);
        const w = img.width * s;
        const h = img.height * s;
        ctx.drawImage(img.image, (W - w) / 2, 220 * u + (H * 0.7 - h) / 2, w, h);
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
