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
  /** Let the app switch to light graphics when the device renders too slowly. */
  graphicsAuto: boolean;
  /** Set when the app (not the user) turned light graphics on, so Settings can explain it. */
  autoDowngraded: boolean;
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
      graphicsAuto: true,
      autoDowngraded: false,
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

/** Renderers that implement WebGL on the CPU; full 3D effects are unusable on them. */
export function isSoftwareRenderer(gl: WebGLRenderingContext | WebGL2RenderingContext): boolean {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(
      ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    );
    return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
  } catch {
    return false;
  }
}
