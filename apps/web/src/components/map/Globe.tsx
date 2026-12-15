'use client';

import 'maplibre-gl/dist/maplibre-gl.css';
import './map.css';
import { MapLoading } from './MapLoading';
import { ensureMaplibre } from '@/lib/map/maplibre';
import type { GeoJSONSource, Map as MLMap, MapLayerMouseEvent, ErrorEvent } from 'maplibre-gl';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { LngLat } from '@roamtwice/domain';
import { along, greatCircle, polyline, type Polyline } from '@roamtwice/simulation';
import { localStyle } from '@/lib/map/style';
import { usePrefs, useReducedMotion } from '@/lib/prefs';

export interface GlobeRoute {
  id: string;
  coordinates: readonly LngLat[];
  color: string;
  schematic: boolean;
}

export interface GlobeHandle {
  flyTo: (lngLat: LngLat, zoom: number) => void;
  home: () => void;
}

const HOME = { center: [80.5, 22] as [number, number], zoom: 2.35 };
const FRAMED = { center: [78.5, 27.5] as [number, number], zoom: 4.2 };

/** Interactive landing globe: real projection, atmosphere, glowing cities and animated corridors. */
export const Globe = forwardRef<
  GlobeHandle,
  {
    routes: GlobeRoute[];
    destinations: { id: string; name: string; lngLat: LngLat }[];
    onPick?: (id: string) => void;
    onFail?: (reason: string) => void;
    /** An overlay (the destination card) the globe's focus point should stay clear of on wide screens. */
    avoid?: RefObject<HTMLElement | null>;
    /** Inside a card (not full screen): no padding, no idle spin, start over India. */
    framed?: boolean;
  }
>(function Globe({ routes, destinations, onPick, onFail, avoid, framed = false }, ref) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MLMap | null>(null);
  const reduced = useReducedMotion();
  const { lowPower } = usePrefs();
  const [loaded, setLoaded] = useState(false);
  const interacted = useRef(false);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;

  useImperativeHandle(ref, () => ({
    flyTo: (lngLat, zoom) => {
      interacted.current = true;
      map.current?.flyTo({
        center: lngLat as [number, number],
        zoom,
        pitch: zoom > 8 ? 50 : 20,
        duration: reduced ? 0 : 2600,
        curve: 1.6,
      });
    },
    home: () =>
      map.current?.flyTo({
        ...(framed ? FRAMED : HOME),
        pitch: 0,
        bearing: 0,
        duration: reduced ? 0 : 1800,
      }),
  }));

  useEffect(() => {
    if (!el.current) return;
    try {
      const c = document.createElement('canvas');
      if (!(c.getContext('webgl2') || c.getContext('webgl'))) throw new Error('no webgl');
    } catch {
      onFail?.('WebGL is not available');
      return;
    }
    const maplibregl = ensureMaplibre();
    const m = new maplibregl.Map({
      container: el.current,
      style: localStyle(window.location.origin, { lowPower: true, buildings: false }),
      center: framed ? FRAMED.center : HOME.center,
      zoom: framed ? FRAMED.zoom : HOME.zoom,
      attributionControl: { compact: true },
      pixelRatio: lowPower ? 1 : Math.min(devicePixelRatio, 2),
      fadeDuration: 0,
    });
    map.current = m;
    // Centre the globe (and every fly-to) in the space between the copy and the destination card.
    const pad = () => {
      if (framed) return m.setPadding({ left: 0, top: 0, right: 0, bottom: 0 });
      const card = avoid?.current?.getBoundingClientRect();
      const right = card?.width ? Math.max(0, Math.round(window.innerWidth - card.left)) : 0;
      m.setPadding(
        window.innerWidth >= 768
          ? { left: Math.round(window.innerWidth * 0.38), top: 0, right, bottom: 0 }
          : { left: 0, top: 0, right: 0, bottom: Math.round(window.innerHeight * 0.35) },
      );
    };
    pad();
    window.addEventListener('resize', pad);
    m.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');
    m.scrollZoom.setWheelZoomRate(1 / 900);
    const stop = () => (interacted.current = true);
    m.on('mousedown', stop);
    m.on('touchstart', stop);
    m.on('wheel', stop);
    m.on('error', (e: ErrorEvent) => {
      if (/webgl|context/i.test(String((e.error as Error | undefined)?.message)))
        onFail?.('Graphics error');
    });
    let raf = 0;
    const lines: Polyline[] = routes.map((r) =>
      polyline(
        r.schematic && r.coordinates.length === 2
          ? greatCircle(r.coordinates[0]!, r.coordinates[1]!, 48)
          : r.coordinates,
      ),
    );
    m.on('load', () => {
      m.addSource('corridors', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: routes.map((r, i) => ({
            type: 'Feature',
            properties: { color: r.color, schematic: r.schematic },
            geometry: {
              type: 'LineString',
              coordinates: lines[i]!.coords as unknown as number[][],
            },
          })),
        },
      });
      m.addSource('comets', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      m.addSource('dest', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: destinations.map((d) => ({
            type: 'Feature',
            properties: { id: d.id, name: d.name },
            geometry: { type: 'Point', coordinates: d.lngLat as unknown as number[] },
          })),
        },
      });
      m.addLayer({
        id: 'corridor-glow',
        type: 'line',
        source: 'corridors',
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 6,
          'line-blur': 6,
          'line-opacity': 0.35,
        },
      });
      m.addLayer({
        id: 'corridor',
        type: 'line',
        source: 'corridors',
        layout: { 'line-cap': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 1.6,
          'line-opacity': 0.9,
          'line-dasharray': [
            'case',
            ['get', 'schematic'],
            ['literal', [2, 2]],
            ['literal', [1, 0]],
          ] as never,
        },
      });
      m.addLayer({
        id: 'comet-glow',
        type: 'circle',
        source: 'comets',
        paint: {
          'circle-radius': 9,
          'circle-color': ['get', 'color'],
          'circle-blur': 1,
          'circle-opacity': 0.7,
        },
      });
      m.addLayer({
        id: 'comet',
        type: 'circle',
        source: 'comets',
        paint: { 'circle-radius': 3, 'circle-color': '#ffffff' },
      });
      m.addLayer({
        id: 'dest-ring',
        type: 'circle',
        source: 'dest',
        paint: {
          'circle-radius': 9,
          'circle-color': 'rgba(0,0,0,0)',
          'circle-stroke-color': '#ff6b4a',
          'circle-stroke-width': 2,
        },
      });
      m.addLayer({
        id: 'dest-label',
        type: 'symbol',
        source: 'dest',
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Bold'],
          'text-size': 13,
          'text-offset': [0, 1.3],
          'text-anchor': 'top',
        },
        paint: { 'text-color': '#fbfaf7', 'text-halo-color': '#070b16', 'text-halo-width': 1.6 },
      });
      m.on('click', 'dest-ring', (e: MapLayerMouseEvent) => {
        const id = e.features?.[0]?.properties?.id as string | undefined;
        if (id) pickRef.current?.(id);
      });
      m.on('mouseenter', 'dest-ring', () => (m.getCanvas().style.cursor = 'pointer'));
      m.on('mouseleave', 'dest-ring', () => (m.getCanvas().style.cursor = ''));
      // One traveller dot per corridor. Animated, they travel along it; with reduced motion they
      // are drawn once, part-way along each corridor, and the globe does not spin.
      const comets = (fraction: (i: number) => number) =>
        (m.getSource('comets') as GeoJSONSource | undefined)?.setData({
          type: 'FeatureCollection',
          features: lines.map((l, i) => ({
            type: 'Feature' as const,
            properties: { color: routes[i]!.color },
            geometry: {
              type: 'Point' as const,
              coordinates: along(l, fraction(i)).lngLat as unknown as number[],
            },
          })),
        });
      setLoaded(true);
      if (reduced) {
        comets((i) => (0.5 + i * 0.17) % 1);
        return;
      }
      const t0 = performance.now();
      const frame = (now: number) => {
        const tt = (now - t0) / 1000;
        comets((i) => (((tt / (6 + i)) % 1) + i * 0.17) % 1);
        if (!framed && !interacted.current && m.getZoom() < 4) {
          const c = m.getCenter();
          m.setCenter([c.lng + 0.015, c.lat]);
        }
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    });
    return () => {
      cancelAnimationFrame(raf);
      setLoaded(false);
      window.removeEventListener('resize', pad);
      m.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced, lowPower]);

  return (
    <div className="absolute inset-0">
      <div
        ref={el}
        className="h-full w-full"
        role="application"
        aria-label="Interactive globe. Drag to rotate; use the destination list for keyboard access."
      />
      {!loaded && <MapLoading variant={framed ? 'map' : 'globe'} label="Loading the globe…" />}
    </div>
  );
});
