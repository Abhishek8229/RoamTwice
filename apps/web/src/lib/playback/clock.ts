'use client';

import { create } from 'zustand';

/**
 * The single authoritative simulation clock. Time is derived from anchors (real time when
 * play/seek/speed changed + sim time at that moment), never accumulated per frame, so
 * pausing, tab suspension and speed changes cannot drift.
 */
export interface ClockState {
  t: number;
  start: number;
  end: number;
  playing: boolean;
  /** Simulated milliseconds per real millisecond. */
  speed: number;
  anchorReal: number;
  anchorSim: number;
  setRange: (start: number, end: number, t?: number) => void;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seek: (t: number) => void;
  setSpeed: (s: number) => void;
  tick: (now: number) => void;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * `initial` seeds the range, playhead and speed so the first render (including the server
 * render) already shows the scene the player opens on, rather than epoch 0 until an effect runs.
 */
export const createClock = (
  initial: { start: number; end: number; t?: number; speed?: number } = { start: 0, end: 1 },
) =>
  create<ClockState>((set, get) => ({
    t: clamp(initial.t ?? initial.start, initial.start, initial.end),
    start: initial.start,
    end: initial.end,
    playing: false,
    speed: initial.speed ?? 1200,
    anchorReal: 0,
    anchorSim: clamp(initial.t ?? initial.start, initial.start, initial.end),
    setRange: (start, end, t) =>
      set({
        start,
        end,
        t: clamp(t ?? start, start, end),
        anchorSim: clamp(t ?? start, start, end),
        anchorReal: performance.now(),
      }),
    play: () => {
      const s = get();
      const t = s.t >= s.end ? s.start : s.t;
      set({ playing: true, t, anchorSim: t, anchorReal: performance.now() });
    },
    pause: () => set({ playing: false }),
    toggle: () => (get().playing ? get().pause() : get().play()),
    seek: (t) => {
      const s = get();
      const v = clamp(t, s.start, s.end);
      set({ t: v, anchorSim: v, anchorReal: performance.now() });
    },
    setSpeed: (speed) => set({ speed, anchorSim: get().t, anchorReal: performance.now() }),
    tick: (now) => {
      const s = get();
      if (!s.playing) return;
      const t = clamp(s.anchorSim + (now - s.anchorReal) * s.speed, s.start, s.end);
      set({ t, playing: t < s.end });
    },
  }));

export type ClockStore = ReturnType<typeof createClock>;

export const SPEEDS: { label: string; value: (span: number) => number; id: string }[] = [
  { id: '1m', label: '1 min/s', value: () => 60 },
  { id: '10m', label: '10 min/s', value: () => 600 },
  { id: '30m', label: '30 min/s', value: () => 1800 },
  { id: '2h', label: '2 h/s', value: () => 7200 },
  { id: 'fit', label: 'Whole trip in 1 min', value: (span) => span / 60_000 },
];
