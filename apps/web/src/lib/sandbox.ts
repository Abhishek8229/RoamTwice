'use client';

import { create } from 'zustand';
import type { Perturbation } from '@roamtwice/domain';

/**
 * Guest/what-if sandbox state. Hypothetical edits live here and never touch a saved revision.
 * Every action records a snapshot so undo returns to the exact previous state and reset to the baseline.
 */
export interface SandboxSnapshot {
  readonly scenario: readonly Perturbation[];
  readonly locks: readonly string[];
  readonly choices: readonly string[];
}

interface SandboxState extends SandboxSnapshot {
  past: SandboxSnapshot[];
  future: SandboxSnapshot[];
  commit: (next: Partial<SandboxSnapshot>) => void;
  setPerturbation: (key: string, p: Perturbation | null) => void;
  toggleLock: (id: string) => void;
  applyChoices: (ids: readonly string[]) => void;
  undo: () => void;
  redo: () => void;
  reset: () => void;
  load: (s: SandboxSnapshot) => void;
}

export const EMPTY: SandboxSnapshot = { scenario: [], locks: [], choices: [] };

/** Stable identity of a perturbation slot so a slider replaces rather than stacks. */
export function perturbationKey(p: Perturbation): string {
  switch (p.type) {
    case 'participant.withdraw':
      return `withdraw:${p.participantId}`;
    case 'day.delay':
      return `delay:${p.dayId}`;
    case 'event.delay':
      return `edelay:${p.eventId}`;
    case 'event.close':
      return `close:${p.eventId}`;
    case 'weather.rain':
      return `rain:${p.dayId}`;
    case 'budget.reduce':
      return `budget:${p.participantId ?? 'all'}`;
    case 'charge.unavailable':
      return `unavail:${p.chargeId}`;
    case 'charge.increase':
      return `increase:${p.chargeId}`;
    case 'transport.missed':
      return `missed:${p.eventId}`;
    case 'experience.add':
      return 'add:experience';
  }
}

export const createSandbox = (initial: SandboxSnapshot = EMPTY) =>
  create<SandboxState>((set, get) => {
    const snap = (): SandboxSnapshot => ({
      scenario: get().scenario,
      locks: get().locks,
      choices: get().choices,
    });
    return {
      ...initial,
      past: [],
      future: [],
      commit: (next) => set({ past: [...get().past.slice(-49), snap()], future: [], ...next }),
      setPerturbation: (key, p) => {
        const rest = get().scenario.filter((x) => perturbationKey(x) !== key);
        // A changed scenario invalidates repairs chosen for the previous one.
        get().commit({ scenario: p ? [...rest, p] : rest, choices: [] });
      },
      toggleLock: (id) => {
        const locks = get().locks.includes(id)
          ? get().locks.filter((x) => x !== id)
          : [...get().locks, id];
        get().commit({ locks, choices: [] });
      },
      applyChoices: (ids) => get().commit({ choices: [...ids] }),
      undo: () => {
        const past = get().past;
        if (!past.length) return;
        set({
          ...past[past.length - 1]!,
          past: past.slice(0, -1),
          future: [snap(), ...get().future],
        });
      },
      redo: () => {
        const [next, ...rest] = get().future;
        if (!next) return;
        set({ ...next, past: [...get().past, snap()], future: rest });
      },
      reset: () => set({ ...EMPTY, past: [...get().past, snap()], future: [] }),
      load: (s) => set({ ...s, past: [], future: [] }),
    };
  });

export type SandboxStore = ReturnType<typeof createSandbox>;
