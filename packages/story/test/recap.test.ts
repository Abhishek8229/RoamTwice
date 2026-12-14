import { describe, expect, it } from 'vitest';
import { evaluate } from '@roamtwice/domain';
import { JAIPUR_PLAN as plan, JAIPUR_PRIVATE as priv } from '@roamtwice/fixtures';
import { buildRecap, drawFrame, locate, publicStory, totalFrames, type Ctx2D } from '../src';

const result = evaluate(plan, priv);

function recordingCtx() {
  const calls: string[] = [];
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
    fillRect: (...a) => calls.push(`rect ${a.join(',')}`),
    fillText: (t, x, y) => calls.push(`text ${t} ${Math.round(x)},${Math.round(y)}`),
    beginPath: () => calls.push('begin'),
    moveTo: (x, y) => calls.push(`m ${x.toFixed(1)},${y.toFixed(1)}`),
    lineTo: (x, y) => calls.push(`l ${x.toFixed(1)},${y.toFixed(1)}`),
    arc: (x, y, r) => calls.push(`arc ${x.toFixed(1)},${y.toFixed(1)},${r}`),
    stroke: () => calls.push('stroke'),
    fill: () => calls.push('fill'),
    save: () => calls.push('save'),
    restore: () => calls.push('restore'),
    setLineDash: (d) => calls.push(`dash ${d.join(',')}`),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    measureText: (t) => ({ width: t.length * 20 }),
    drawImage: () => calls.push('image'),
  };
  return { ctx, calls };
}

describe('Travel Wrapped (F11)', () => {
  it('works with no photos or GPS and labels planned vs recorded values', () => {
    const s = buildRecap({ doc: plan, result, travelerId: 'guest-1', actuals: [] });
    expect(s.slides.find((x) => x.kind === 'planned_vs_actual')!.include).toBe(false);
    const stats = s.slides.find((x) => x.kind === 'stats')!.stats!;
    expect(stats.find((x) => x.label === 'Planned spend')).toMatchObject({
      value: '₹7,700',
      basis: 'planned',
    });
    expect(stats.find((x) => x.label === 'Distance')!.basis).toBe('estimated');
  });

  it('uses recorded check-ins and payments when present', () => {
    const s = buildRecap({
      doc: plan,
      result,
      travelerId: 'guest-1',
      recordedShareMinor: 812_300,
      actuals: [
        {
          type: 'checkin',
          eventId: 'hawa-mahal',
          travelerId: 'guest-1',
          observedAt: '2027-02-14T05:05:00Z',
        },
        {
          type: 'skip',
          eventId: 'rooftop-cafe',
          travelerId: 'guest-1',
          observedAt: '2027-02-14T10:00:00Z',
        },
      ],
    });
    const pva = s.slides.find((x) => x.kind === 'planned_vs_actual')!;
    expect(pva.include).toBe(true);
    expect(pva.items).toContain('Skipped: Rooftop café');
    expect(
      s.slides.find((x) => x.kind === 'stats')!.stats!.find((x) => x.label === 'Spent'),
    ).toMatchObject({ value: '₹8,123', basis: 'recorded' });
  });

  it('public variant drops names and unapproved photos', () => {
    const s = buildRecap({
      doc: plan,
      result,
      travelerId: 'guest-1',
      actuals: [],
      includeNames: true,
      photos: [{ id: 'p1' }, { id: 'p2' }],
    });
    expect(s.slides[0]!.caption).toContain('Meera');
    const pub = publicStory(s, ['p2']);
    expect(pub.slides[0]!.caption).not.toContain('Meera');
    expect(pub.slides.filter((x) => x.kind === 'photo').map((x) => x.photoId)).toEqual(['p2']);
  });

  it('renders deterministic frames: the same frame twice gives identical drawing commands', () => {
    const s = buildRecap({ doc: plan, result, travelerId: 'guest-1', actuals: [] });
    const fps = 30;
    const n = totalFrames(s, fps);
    expect(n).toBe((3 + 6 + 4 + 4 + 3) * fps);
    for (const f of [0, 100, 250, n - 1]) {
      const a = recordingCtx();
      const b = recordingCtx();
      drawFrame(a.ctx, s, f, { width: 540, height: 960, fps, fontFamily: 'Noto Sans' });
      drawFrame(b.ctx, s, f, { width: 540, height: 960, fps, fontFamily: 'Noto Sans' });
      expect(a.calls).toEqual(b.calls);
    }
    expect(locate(s, 3 * fps + 1, fps)!.slide.kind).toBe('route');
  });
});
