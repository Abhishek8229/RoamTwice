import { describe, expect, it } from 'vitest';
import { evaluate, formatClock, toInstant } from '@roamtwice/domain';
import { JAIPUR_PLAN as plan, JAIPUR_PRIVATE as priv } from '@roamtwice/fixtures';
import { along, buildPlayback, polyline, sceneAt, spentBy } from '../src';

const at = (date: string, time: string) => toInstant({ date, time, zone: 'Asia/Kolkata' });

describe('playback (F02)', () => {
  const result = evaluate(plan, priv);
  const index = buildPlayback(plan, result);

  it('direct seek and sequential play give identical scenes (no drift)', () => {
    const target = at('2027-02-14', '11:07');
    const direct = sceneAt(plan, index, target);
    let last = direct;
    for (let t = index.start; t <= target; t += 37_000) last = sceneAt(plan, index, t);
    expect(last.t).toBeLessThanOrEqual(target);
    expect(JSON.stringify(sceneAt(plan, index, target))).toBe(JSON.stringify(direct));
    // scrubbing backwards then forwards again
    sceneAt(plan, index, index.end);
    sceneAt(plan, index, index.start);
    expect(JSON.stringify(sceneAt(plan, index, target))).toBe(JSON.stringify(direct));
  });

  it('prepaid costs count at the start and are never charged twice', () => {
    const atStart = spentBy(index, 'guest-1', index.start);
    // stay share 2400 + outbound train 800 + return train 850 prepaid
    expect(atStart).toBe((2400 + 800 + 850) * 100);
    expect(spentBy(index, 'guest-1', index.end)).toBe(7700 * 100);
    // seeking past check-in repeatedly does not add the stay again
    const t = at('2027-02-13', '13:00');
    expect(spentBy(index, 'guest-1', t)).toBe(spentBy(index, 'guest-1', t));
  });

  it('three origins converge: travelers are apart early Saturday and together at the meet', () => {
    const early = sceneAt(plan, index, at('2027-02-13', '08:00'));
    const keys = new Set(early.travelers.map((t) => t.groupKey));
    expect(keys.size).toBeGreaterThanOrEqual(3);
    const meet = sceneAt(plan, index, at('2027-02-13', '11:40'));
    expect(new Set(meet.travelers.map((t) => t.groupKey)).size).toBe(1);
    expect(meet.travelers[0]!.eventId).toBe('sat-meet');
  });

  it('scrubbing across midnight keeps everyone at the stay overnight', () => {
    for (const time of ['23:59']) {
      const s = sceneAt(plan, index, at('2027-02-13', time));
      expect(s.travelers.every((t) => t.eventId === 'sat-rest')).toBe(true);
    }
    const s2 = sceneAt(plan, index, at('2027-02-14', '00:01'));
    expect(s2.travelers.every((t) => t.eventId === 'sat-rest')).toBe(true);
  });

  it('follows the return leg and reports the next fixed commitment', () => {
    const s = sceneAt(plan, index, at('2027-02-14', '17:00'));
    expect(s.nextFixed?.event.id).toBe('train-home');
    expect(s.nextFixed?.minutesUntil).toBe(90);
    const onTrain = sceneAt(plan, index, at('2027-02-14', '20:00'));
    expect(onTrain.travelers.every((t) => t.moving && t.mode === 'train')).toBe(true);
  });

  it('a missed train strands travelers at the station instead of moving them', () => {
    const r = evaluate(plan, priv, {
      scenario: [{ type: 'day.delay', dayId: 'sunday', minutes: 90 }],
    });
    const idx = buildPlayback(plan, r);
    const s = sceneAt(plan, idx, at('2027-02-14', '20:00'));
    expect(s.travelers.every((t) => !t.moving && t.status === 'missed')).toBe(true);
    expect(
      formatClock(r.events.find((e) => e.id === 'arrive-station')!.start, 'Asia/Kolkata'),
    ).toBe('19:00');
  });

  it('a withdrawn traveler stays out of the scene totals', () => {
    const r = evaluate(plan, priv, {
      scenario: [{ type: 'participant.withdraw', participantId: 'guest-5' }],
    });
    const idx = buildPlayback(plan, r);
    const s = sceneAt(plan, idx, idx.end);
    expect(s.travelers.find((t) => t.id === 'guest-5')!.spentMinor).toBe(0);
    expect(s.groupSpentMinor).toBe(4 * 8300 * 100);
  });
});

describe('geometry', () => {
  it('handles duplicate points, zero length and the antimeridian', () => {
    const p = polyline([
      [10, 10],
      [10, 10],
      [10, 10],
    ]);
    expect(p.length).toBe(0);
    expect(along(p, 0.5).lngLat).toEqual([10, 10]);
    const dl = polyline([
      [179.5, 0],
      [-179.5, 0],
    ]);
    expect(dl.length).toBeLessThan(120_000);
    const mid = along(dl, 0.5).lngLat;
    expect(Math.abs(Math.abs(mid[0]) - 180)).toBeLessThan(1e-6);
  });
});
