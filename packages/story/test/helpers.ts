import { hash53 } from '@roamtwice/domain';
import type { Ctx2D } from '../src';

/** A Canvas 2D stand-in that records every drawing command (with rounded coordinates). */
export function recordingCtx() {
  const calls: string[] = [];
  const n = (v: number) => v.toFixed(2);
  const ctx: Ctx2D = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    fillRect: (...a) => calls.push(`rect ${a.map(n).join(',')}`),
    fillText: (t, x, y) => calls.push(`text ${t} ${n(x)},${n(y)}`),
    beginPath: () => calls.push('begin'),
    moveTo: (x, y) => calls.push(`m ${n(x)},${n(y)}`),
    lineTo: (x, y) => calls.push(`l ${n(x)},${n(y)}`),
    arc: (x, y, r) => calls.push(`arc ${n(x)},${n(y)},${n(r)}`),
    stroke: () => calls.push(`stroke ${String(ctx.strokeStyle)} ${n(ctx.lineWidth)}`),
    fill: () => calls.push(`fill ${String(ctx.fillStyle)} ${n(ctx.globalAlpha)}`),
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    setLineDash: (d) => calls.push(`dash ${d.map(n).join(',')}`),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    measureText: (t) => ({ width: t.length * 20 }),
    drawImage: (_img: unknown, ...a: number[]) => calls.push(`image ${a.map(n).join(',')}`),
  };
  return { ctx, calls };
}

export function hashCalls(calls: readonly string[]): string {
  return hash53(calls.join('\n'));
}
