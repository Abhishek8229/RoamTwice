'use client';

import dynamic from 'next/dynamic';
import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { LngLat } from '@roamtwice/domain';
import type { GlobeHandle, GlobeRoute } from '@/components/map/Globe';
import { MapLoading } from '@/components/map/MapLoading';

const Globe = dynamic(() => import('@/components/map/Globe').then((m) => m.Globe), {
  ssr: false,
  loading: () => <MapLoading variant="map" label="Loading the map…" />,
});

export interface DiscoverMapHandle {
  /** Fly to a destination and highlight its corridors. */
  focus: (candidateId: string) => void;
}

/**
 * Linked map for destination results (F01/F05): every traveler's corridor to each feasible
 * destination, the top-ranked one highlighted. Lines are schematic (straight great circles
 * between city centres), labelled as such; the list next to it is the accessible equivalent.
 */
export const DiscoverMap = forwardRef<
  DiscoverMapHandle,
  {
    travelers: { id: string; origin: { city: string; lngLat: LngLat } | null }[];
    candidates: { id: string; name: string; lngLat: LngLat }[];
    feasibleIds: readonly string[];
    rankedFirstId: string | null;
    onPick: (candidateId: string) => void;
  }
>(function DiscoverMap({ travelers, candidates, feasibleIds, rankedFirstId, onPick }, ref) {
  const globe = useRef<GlobeHandle>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const highlight = rankedFirstId;

  useImperativeHandle(ref, () => ({
    focus: (id) => {
      const c = candidates.find((x) => x.id === id);
      if (!c) return;
      globe.current?.flyTo(c.lngLat, 6.5);
    },
  }));

  const routes = useMemo<GlobeRoute[]>(() => {
    const origins = new Map<string, LngLat>();
    for (const t of travelers) if (t.origin) origins.set(t.origin.city, t.origin.lngLat);
    const out: GlobeRoute[] = [];
    for (const c of candidates) {
      if (!feasibleIds.includes(c.id)) continue;
      for (const [city, from] of origins)
        out.push({
          id: `${city}-${c.id}`,
          coordinates: [from, c.lngLat],
          color: c.id === highlight ? '#ffc145' : '#5aa9ff',
          schematic: true,
        });
    }
    return out;
  }, [travelers, candidates, feasibleIds, highlight]);

  if (failed)
    return (
      <p className="rounded-card bg-white/5 p-4 text-sm text-ink-300">
        The map is unavailable here ({failed}). The ranked list below has every result.
      </p>
    );
  return (
    <figure className="relative h-64 overflow-hidden rounded-card border border-white/10 bg-ink-950 sm:h-80">
      <Globe
        // The globe draws its corridors once; remount when the ranking (and so the highlight) changes.
        key={`${highlight ?? 'none'}:${feasibleIds.join(',')}`}
        ref={globe}
        framed
        routes={routes}
        destinations={candidates.map((c) => ({ id: c.id, name: c.name, lngLat: c.lngLat }))}
        onPick={onPick}
        onFail={setFailed}
      />
      <figcaption className="pointer-events-none absolute left-3 top-3 rounded-pill bg-ink-950/80 px-3 py-1 text-xs text-ink-200">
        Straight lines from each origin city, not routes.{' '}
        <span className="text-saffron">Yellow</span>: top result.
      </figcaption>
    </figure>
  );
});
