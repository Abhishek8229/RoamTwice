'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export type MapMode = 'local' | 'openfreemap';

interface Prefs {
  reducedMotion: boolean | null; // null = follow the system
  lowPower: boolean;
  terrain: boolean;
  buildings: boolean;
  mapMode: MapMode;
  sound: boolean;
  set: (p: Partial<Omit<Prefs, 'set'>>) => void;
}

export const usePrefs = create<Prefs>()(
  persist(
    (set) => ({
      reducedMotion: null,
      lowPower: false,
      terrain: true,
      buildings: true,
      mapMode: (process.env.NEXT_PUBLIC_MAP_MODE as MapMode) || 'local',
      sound: false,
      set: (p) => set(p),
    }),
    { name: 'roamtwice-prefs' },
  ),
);

export function systemPrefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function useReducedMotion(): boolean {
  const pref = usePrefs((s) => s.reducedMotion);
  return pref ?? systemPrefersReducedMotion();
}
