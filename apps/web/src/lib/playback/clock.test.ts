import { describe, expect, it } from 'vitest';
import { createClock } from './clock';

describe('createClock', () => {
  it('starts on the seeded range, playhead and speed before any effect runs', () => {
    const clock = createClock({ start: 1_000, end: 9_000, t: 4_000, speed: 60 });
    expect(clock.getState()).toMatchObject({
      start: 1_000,
      end: 9_000,
      t: 4_000,
      anchorSim: 4_000,
      speed: 60,
      playing: false,
    });
  });

  it('clamps a seeded playhead into the range and defaults it to the start', () => {
    expect(createClock({ start: 1_000, end: 9_000, t: 20_000 }).getState().t).toBe(9_000);
    expect(createClock({ start: 1_000, end: 9_000 }).getState().t).toBe(1_000);
  });

  it('keeps the previous defaults without a seed', () => {
    expect(createClock().getState()).toMatchObject({ start: 0, end: 1, t: 0, speed: 1200 });
  });
});
