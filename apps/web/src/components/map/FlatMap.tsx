'use client';

import { useEffect, useState } from 'react';
import type { PlanDocument } from '@roamtwice/domain';
import { sceneAt, type PlaybackIndex } from '@roamtwice/simulation';
import type { ClockStore } from '@/lib/playback/clock';

/**
 * Complete low-power / no-WebGL fallback: an SVG route map in an equirectangular projection
 * driven by the same clock and scene function as the 3D map. Clearly labelled.
 */
export function FlatMap({
  plan,
  index,
  clock,
  reason,
  riskEventIds,
}: {
  plan: PlanDocument;
  index: PlaybackIndex | null;
  clock: ClockStore;
  reason: string;
  riskEventIds: readonly string[];
}) {
  const [t, setT] = useState(() => clock.getState().t);
  useEffect(() => clock.subscribe((s) => setT(s.t)), [clock]);
  const pts = [
    ...plan.places.filter((p) => !p.private).map((p) => p.lngLat),
    ...plan.routes.flatMap((r) => r.coordinates),
  ];
  const focusPts = plan.places.filter((p) => p.kind !== 'station' || true).map((p) => p.lngLat);
  const all = pts.length ? pts : focusPts;
  const minX = Math.min(...all.map((p) => p[0]));
  const maxX = Math.max(...all.map((p) => p[0]));
  const minY = Math.min(...all.map((p) => p[1]));
  const maxY = Math.max(...all.map((p) => p[1]));
  const W = 1000;
  const H = 700;
  const k = Math.min(W / Math.max(1e-6, maxX - minX), H / Math.max(1e-6, maxY - minY)) * 0.9;
  const x = (lng: number) => (lng - minX) * k + (W - (maxX - minX) * k) / 2;
  const y = (lat: number) => H - ((lat - minY) * k + (H - (maxY - minY) * k) / 2);
  const scene = index ? sceneAt(plan, index, t) : null;
  const risk = new Set(riskEventIds);
  return (
    <div className="absolute inset-0 bg-ink-900">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-full w-full"
        role="img"
        aria-label="Simplified route map"
      >
        {plan.routes.map((r) => {
          const atRisk = plan.events.some((e) => e.routeId === r.id && risk.has(e.id));
          return (
            <polyline
              key={r.id}
              fill="none"
              stroke={atRisk ? '#ff5b45' : r.geometrySource === 'osm' ? '#5aa9ff' : '#ffc145'}
              strokeWidth={3}
              strokeDasharray={r.geometrySource === 'osm' ? undefined : '6 6'}
              points={r.coordinates.map((c) => `${x(c[0])},${y(c[1])}`).join(' ')}
              opacity={0.8}
            />
          );
        })}
        {plan.places
          .filter((p) => !p.private)
          .map((p) => (
            <g key={p.id}>
              <circle
                cx={x(p.lngLat[0])}
                cy={y(p.lngLat[1])}
                r={6}
                fill="#fbfaf7"
                stroke="#070b16"
                strokeWidth={2}
              />
              <text x={x(p.lngLat[0]) + 9} y={y(p.lngLat[1]) + 4} fill="#c9d2e8" fontSize={14}>
                {p.name}
              </text>
            </g>
          ))}
        {scene?.travelers.map((tr, i) => {
          const color = plan.travelers.find((p) => p.id === tr.id)?.color ?? '#fff';
          return (
            <circle
              key={tr.id}
              cx={x(tr.lngLat[0]) + (i % 3) * 5}
              cy={y(tr.lngLat[1]) + Math.floor(i / 3) * 5}
              r={7}
              fill={color}
              stroke={tr.status === 'missed' ? '#ff5b45' : '#070b16'}
              strokeWidth={3}
            />
          );
        })}
      </svg>
      <p className="absolute left-4 top-20 max-w-sm rounded-xl bg-ink-800/90 p-3 text-xs text-ink-200">
        Simplified 2D view ({reason}). Times, costs and positions come from the same simulation as
        the 3D map. Dashed lines are approximate paths.
      </p>
    </div>
  );
}
