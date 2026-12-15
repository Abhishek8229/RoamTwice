'use client';

import 'maplibre-gl/dist/maplibre-gl.css';
import './map.css';
import { MapLoading } from './MapLoading';
import { ensureMaplibre } from '@/lib/map/maplibre';
import type {
  GeoJSONSource,
  LngLatBoundsLike,
  Map as MLMap,
  MapLayerMouseEvent,
  Marker,
  ErrorEvent,
} from 'maplibre-gl';
import type { Feature } from 'geojson';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { LngLat, PlanDocument } from '@roamtwice/domain';
import { daylight, sceneAt, type PlaybackIndex, type Scene } from '@roamtwice/simulation';
import { localStyle, OPENFREEMAP_STYLE, terrainSource } from '@/lib/map/style';
import { isSoftwareRenderer, usePrefs, useReducedMotion } from '@/lib/prefs';
import { toast } from '@/components/ui/Toast';
import type { ClockStore } from '@/lib/playback/clock';

export interface TripMapHandle {
  flyTo: (lngLat: LngLat, zoom?: number) => void;
  fitTrip: () => void;
  recenter: () => void;
  stop: () => void;
}

interface Props {
  plan: PlanDocument;
  index: PlaybackIndex | null;
  clock: ClockStore;
  selectedEventId: string | null;
  followTravelerId: string | null;
  riskEventIds: readonly string[];
  onSelectPlace?: (placeId: string) => void;
  onSelectTraveler?: (travelerId: string) => void;
  onUserMove?: () => void;
  onFallback?: (reason: string) => void;
  initialView?: { center: LngLat; zoom: number };
  /** Other members' map cursors: where each is looking (their selected stop). */
  peerPins?: readonly { id: string; name: string; color: string; lngLat: LngLat }[];
}

const MODE_COLOR: Record<string, string> = {
  train: '#ffc145',
  bus: '#5aa9ff',
  cab: '#4ad6a7',
  auto: '#4ad6a7',
  car: '#4ad6a7',
  walk: '#e6ebf6',
  flight: '#c38bff',
  metro: '#ff8fc7',
};
const VEHICLE: Record<string, [number, number, number]> = {
  train: [46, 9, 8],
  bus: [30, 11, 10],
  cab: [22, 10, 7],
  auto: [18, 10, 8],
  car: [22, 10, 7],
  walk: [0, 0, 0],
  flight: [34, 30, 10],
  metro: [40, 9, 8],
};

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

function metersPerPixel(lat: number, zoom: number) {
  return (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
}

function box(center: LngLat, headingDeg: number, lengthM: number, widthM: number): number[][] {
  const [lng, lat] = center;
  const mLat = 1 / 110540;
  const mLng = 1 / (111320 * Math.cos((lat * Math.PI) / 180));
  const h = (headingDeg * Math.PI) / 180;
  const fx = Math.sin(h);
  const fy = Math.cos(h);
  const rx = Math.cos(h);
  const ry = -Math.sin(h);
  const pts = [
    [lengthM / 2, widthM / 2],
    [lengthM / 2, -widthM / 2],
    [-lengthM / 2, -widthM / 2],
    [-lengthM / 2, widthM / 2],
  ].map(([a, b]) => {
    // Rounded nose: shrink the front corners slightly so heading reads at a glance.
    const x = fx * a! + rx * b! * (a! > 0 ? 0.6 : 1);
    const y = fy * a! + ry * b! * (a! > 0 ? 0.6 : 1);
    return [lng + x * mLng, lat + y * mLat];
  });
  return [...pts, pts[0]!];
}

export const TripMap = forwardRef<TripMapHandle, Props>(function TripMap(props, ref) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const [ready, setReady] = useState(false);
  const { lowPower, terrain, buildings, mapMode, graphicsAuto } = usePrefs();
  const reduced = useReducedMotion();
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;

  const tripBounds = (): LngLatBoundsLike | null => {
    const pts = props.plan.places.filter((p) => !p.private).map((p) => p.lngLat);
    if (!pts.length) return null;
    const lngs = pts.map((p) => p[0]);
    const lats = pts.map((p) => p[1]);
    return [
      [Math.min(...lngs), Math.min(...lats)],
      [Math.max(...lngs), Math.max(...lats)],
    ];
  };

  // Live presence: one small labelled pin per other member at the stop they are looking at.
  const pins = useRef(new Map<string, { marker: Marker; key: string }>());
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const maplibregl = ensureMaplibre();
    const want = new Map((props.peerPins ?? []).map((p) => [p.id, p]));
    for (const [id, pin] of pins.current)
      if (!want.has(id)) {
        pin.marker.remove();
        pins.current.delete(id);
      }
    for (const p of want.values()) {
      const key = `${p.lngLat[0]},${p.lngLat[1]},${p.name},${p.color}`;
      const have = pins.current.get(p.id);
      if (have?.key === key) continue;
      have?.marker.remove();
      const el = document.createElement('div');
      el.className = 'peer-pin';
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', `${p.name} is looking here`);
      el.style.setProperty('--peer', p.color);
      el.textContent = p.name.slice(0, 1).toUpperCase();
      const marker = new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [14, -6] })
        .setLngLat(p.lngLat as [number, number])
        .addTo(map);
      pins.current.set(p.id, { marker, key });
    }
  }, [props.peerPins, ready]);
  useEffect(() => {
    const all = pins.current;
    return () => {
      for (const pin of all.values()) pin.marker.remove();
      all.clear();
    };
  }, []);

  useImperativeHandle(ref, () => ({
    flyTo: (lngLat, zoom = 13) =>
      mapRef.current?.flyTo({
        center: lngLat as [number, number],
        zoom,
        pitch: zoom > 12 ? 55 : 30,
        duration: reducedRef.current ? 0 : 2200,
        essential: false,
      }),
    fitTrip: () => {
      const b = tripBounds();
      if (b)
        mapRef.current?.fitBounds(b, {
          padding: 80,
          duration: reducedRef.current ? 0 : 1600,
          pitch: 40,
        });
    },
    recenter: () => {
      const v = props.initialView;
      if (v)
        mapRef.current?.flyTo({
          center: v.center as [number, number],
          zoom: v.zoom,
          pitch: 45,
          bearing: -10,
          duration: reducedRef.current ? 0 : 1400,
        });
    },
    stop: () => mapRef.current?.stop(),
  }));

  // Create the map once per style mode.
  useEffect(() => {
    if (!container.current) return;
    if (!webglAvailable()) {
      props.onFallback?.('WebGL is not available on this device');
      return;
    }
    const origin = window.location.origin;
    const maplibregl = ensureMaplibre();
    const map = new maplibregl.Map({
      container: container.current,
      style:
        mapMode === 'openfreemap' ? OPENFREEMAP_STYLE : localStyle(origin, { lowPower, buildings }),
      center: (props.initialView?.center as [number, number]) ?? [78.9, 22.5],
      zoom: props.initialView?.zoom ?? 3,
      pitch: 40,
      bearing: -12,
      maxPitch: 80,
      attributionControl: { compact: true },
      pixelRatio: lowPower ? 1 : Math.min(window.devicePixelRatio, 2),
      fadeDuration: reduced ? 0 : 200,
      canvasContextAttributes: { antialias: !lowPower },
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
    map.on('error', (e: ErrorEvent) => {
      const msg = (e.error as Error | undefined)?.message ?? '';
      if (!disposed && /webgl/i.test(msg)) propsRef.current.onFallback?.(msg);
    });
    let disposed = false;
    // map.remove() deliberately loses the context; only a loss while mounted means trouble.
    map
      .getCanvas()
      .addEventListener(
        'webglcontextlost',
        () => !disposed && propsRef.current.onFallback?.('The graphics context was lost'),
      );
    const userMove = () => propsRef.current.onUserMove?.();
    map.on('dragstart', userMove);
    map.on('wheel', userMove);
    map.on('load', () => {
      if (mapMode === 'openfreemap') map.setProjection({ type: 'globe' });
      if (terrain && !lowPower) {
        map.addSource(
          'dem',
          terrainSource(
            process.env.NEXT_PUBLIC_TERRAIN_TILES ??
              'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
          ),
        );
        map.addSource(
          'dem-shade',
          terrainSource(
            process.env.NEXT_PUBLIC_TERRAIN_TILES ??
              'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png',
          ),
        );
        map.addLayer(
          {
            id: 'hillshade',
            type: 'hillshade',
            source: 'dem-shade',
            minzoom: 7,
            paint: {
              'hillshade-shadow-color': '#050912',
              'hillshade-highlight-color': '#2c4270',
              'hillshade-exaggeration': 0.35,
            },
          },
          map.getLayer('jp-park') ? 'jp-park' : undefined,
        );
        map.setTerrain({ source: 'dem', exaggeration: 1.2 });
      }
      addTripLayers(map);
      setReady(true);
      adaptGraphics(map);
    });
    return () => {
      disposed = true;
      setReady(false);
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapMode, lowPower, terrain, buildings]);

  /**
   * Automatic quality adaptation (brief section 16): on a software WebGL renderer, or when the
   * first seconds of rendering run below ~20 fps, switch to light graphics (no terrain or 3D
   * buildings, 1x pixel ratio, no antialiasing) and say so. Users can turn it back in Settings.
   */
  function adaptGraphics(map: MLMap) {
    if (!graphicsAuto || lowPower) return;
    const downgrade = (why: string) => {
      // Rebuild the map outside MapLibre's own load/render callbacks.
      setTimeout(() => usePrefs.getState().set({ lowPower: true, autoDowngraded: true }), 0);
      toast(
        `${why} Switched to light graphics for smoother playback (Settings to change).`,
        'info',
      );
    };
    const gl = map.painter?.context?.gl as WebGLRenderingContext | undefined;
    if (gl && isSoftwareRenderer(gl)) return downgrade('This device draws maps without a GPU.');
    const frames: number[] = [];
    let last = performance.now();
    let raf = 0;
    const started = last;
    const sample = (t: number) => {
      frames.push(t - last);
      last = t;
      if (t - started < 3000 && mapRef.current === map) raf = requestAnimationFrame(sample);
      else {
        frames.sort((a, b) => a - b);
        const median = frames[Math.floor(frames.length / 2)] ?? 0;
        if (mapRef.current === map && frames.length > 10 && median > 50)
          downgrade('Playback was running slowly.');
      }
    };
    // Measure after the first tiles settle.
    setTimeout(() => (raf = requestAnimationFrame(sample)), 1500);
    map.once('remove', () => cancelAnimationFrame(raf));
  }
  function addTripLayers(map: MLMap) {
    const empty = { type: 'FeatureCollection' as const, features: [] };
    map.addSource('trip-routes', { type: 'geojson', data: empty, lineMetrics: true });
    map.addSource('trip-places', { type: 'geojson', data: empty });
    map.addSource('travelers', { type: 'geojson', data: empty });
    map.addSource('vehicles', { type: 'geojson', data: empty });
    map.addLayer({
      id: 'route-casing',
      type: 'line',
      source: 'trip-routes',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#070b16',
        'line-width': ['interpolate', ['linear'], ['zoom'], 4, 3, 15, 9],
        'line-opacity': 0.75,
      },
    });
    map.addLayer({
      id: 'route-line',
      type: 'line',
      source: 'trip-routes',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['case', ['get', 'risk'], '#ff5b45', ['get', 'color']],
        'line-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          4,
          ['case', ['get', 'selected'], 3.5, 1.8],
          15,
          ['case', ['get', 'selected'], 7, 4],
        ],
        'line-opacity': ['case', ['get', 'active'], 1, 0.55],
      },
    });
    map.addLayer({
      id: 'route-estimate',
      type: 'line',
      source: 'trip-routes',
      filter: ['get', 'estimate'],
      paint: {
        'line-color': '#070b16',
        'line-width': ['interpolate', ['linear'], ['zoom'], 4, 1.2, 15, 2.5],
        'line-dasharray': [1, 2.5],
      },
    });
    map.addLayer({
      id: 'place-dot',
      type: 'circle',
      source: 'trip-places',
      paint: {
        'circle-radius': [
          'interpolate',
          ['linear'],
          ['zoom'],
          5,
          3,
          15,
          ['case', ['get', 'selected'], 11, 7],
        ],
        'circle-color': [
          'case',
          ['get', 'risk'],
          '#ff5b45',
          ['get', 'selected'],
          '#ffc145',
          '#fbfaf7',
        ],
        'circle-stroke-color': '#070b16',
        'circle-stroke-width': 2,
      },
    });
    map.addLayer({
      id: 'place-label',
      type: 'symbol',
      source: 'trip-places',
      minzoom: 11,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Bold'],
        'text-size': 12,
        'text-offset': [0, 1.1],
        'text-anchor': 'top',
        'text-max-width': 10,
        'text-optional': true,
      },
      paint: { 'text-color': '#fbfaf7', 'text-halo-color': '#070b16', 'text-halo-width': 1.6 },
    });
    map.addLayer({
      id: 'vehicle',
      type: 'fill-extrusion',
      source: 'vehicles',
      paint: {
        'fill-extrusion-color': ['get', 'color'],
        'fill-extrusion-height': ['get', 'h'],
        'fill-extrusion-base': ['get', 'b'],
        'fill-extrusion-opacity': 0.95,
      },
    });
    map.addLayer({
      id: 'traveler-halo',
      type: 'circle',
      source: 'travelers',
      paint: {
        'circle-radius': ['case', ['get', 'followed'], 14, 9],
        'circle-color': ['get', 'color'],
        'circle-opacity': 0.25,
        'circle-blur': 0.6,
      },
    });
    map.addLayer({
      id: 'traveler-dot',
      type: 'circle',
      source: 'travelers',
      paint: {
        'circle-radius': ['case', ['get', 'followed'], 7, 5.5],
        'circle-color': ['get', 'color'],
        'circle-stroke-color': ['case', ['get', 'missed'], '#ff5b45', '#070b16'],
        'circle-stroke-width': ['case', ['get', 'missed'], 3, 2],
      },
    });
    map.addLayer({
      id: 'traveler-label',
      type: 'symbol',
      source: 'travelers',
      minzoom: 12.5,
      layout: {
        'text-field': ['get', 'name'],
        'text-font': ['Noto Sans Bold'],
        'text-size': 11,
        'text-offset': [0, -1.5],
        'text-allow-overlap': false,
        'text-optional': true,
      },
      paint: {
        'text-color': ['get', 'color'],
        'text-halo-color': '#070b16',
        'text-halo-width': 1.5,
      },
    });
    map.on('click', 'place-dot', (e: MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.id as string | undefined;
      if (id) propsRef.current.onSelectPlace?.(id);
    });
    map.on('click', 'traveler-dot', (e: MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.id as string | undefined;
      if (id) propsRef.current.onSelectTraveler?.(id);
    });
    for (const l of ['place-dot', 'traveler-dot']) {
      map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer'));
      map.on('mouseleave', l, () => (map.getCanvas().style.cursor = ''));
    }
  }

  // Static trip data: routes and places (re-set when plan, selection or risk changes).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const selected = props.selectedEventId;
    const risk = new Set(props.riskEventIds);
    const selEvent = props.plan.events.find((e) => e.id === selected);
    const routeEvents = new Map<string, string[]>();
    for (const e of props.plan.events)
      if (e.routeId) routeEvents.set(e.routeId, [...(routeEvents.get(e.routeId) ?? []), e.id]);
    const routes = props.plan.routes.map((r) => {
      const evs = routeEvents.get(r.id) ?? [];
      return {
        type: 'Feature' as const,
        properties: {
          id: r.id,
          color: MODE_COLOR[r.mode] ?? '#ffffff',
          estimate: r.geometrySource !== 'osm',
          selected: !!selEvent && selEvent.routeId === r.id,
          risk: evs.some((x) => risk.has(x)),
          active: evs.length > 0,
        },
        geometry: {
          type: 'LineString' as const,
          coordinates: r.coordinates as unknown as number[][],
        },
      };
    });
    const selPlace = selEvent?.placeId ?? selEvent?.toPlaceId;
    const places = props.plan.places
      .filter((p) =>
        props.plan.events.some(
          (e) => e.placeId === p.id || e.toPlaceId === p.id || e.fromPlaceId === p.id,
        ),
      )
      .map((p) => ({
        type: 'Feature' as const,
        properties: {
          id: p.id,
          name: p.name,
          selected: p.id === selPlace,
          risk: props.plan.events.some((e) => risk.has(e.id) && e.placeId === p.id),
        },
        geometry: { type: 'Point' as const, coordinates: p.lngLat as unknown as number[] },
      }));
    (map.getSource('trip-routes') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: routes,
    });
    (map.getSource('trip-places') as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: places,
    });
  }, [ready, props.plan, props.selectedEventId, props.riskEventIds]);

  // Per-frame scene: subscribe to the clock outside React rendering.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !props.index) return;
    const index = props.index;
    let raf = 0;
    let pending = false;
    let lastSky = 0;
    let lastFollow = 0;
    const colors = new Map(props.plan.travelers.map((t) => [t.id, t.color]));
    const names = new Map(props.plan.travelers.map((t) => [t.id, t.name]));
    const draw = () => {
      pending = false;
      // The map may have been replaced (quality change) between scheduling and drawing.
      if (mapRef.current !== map || !map.isStyleLoaded()) return;
      const t = props.clock.getState().t;
      const scene: Scene = sceneAt(props.plan, index, t);
      const zoom = map.getZoom();
      const groups = new Map<string, typeof scene.travelers>();
      for (const tr of scene.travelers) {
        if (index.travelers.find((x) => x.id === tr.id)?.withdrawn) continue;
        groups.set(tr.groupKey, [...(groups.get(tr.groupKey) ?? []), tr]);
      }
      const travelers: Feature[] = [];
      const vehicles: Feature[] = [];
      for (const [, members] of groups) {
        const lead = members[0]!;
        const mpp = metersPerPixel(lead.lngLat[1], zoom);
        if (lead.moving && lead.mode && lead.mode !== 'walk') {
          const [L, W, H] = VEHICLE[lead.mode] ?? [22, 10, 7];
          const scale = Math.min(mpp, 400);
          vehicles.push({
            type: 'Feature',
            properties: {
              color: MODE_COLOR[lead.mode] ?? '#fff',
              h: H * scale + (lead.mode === 'flight' ? 2000 : 0),
              b: lead.mode === 'flight' ? 1800 : 0,
            },
            geometry: {
              type: 'Polygon',
              coordinates: [box(lead.lngLat, lead.heading, L * scale, W * scale)],
            },
          });
        }
        members.forEach((m, i) => {
          // Spread co-located travelers on a small ring so each stays selectable.
          const n = members.length;
          const r = n > 1 ? 12 * mpp : 0;
          const a = (i / n) * Math.PI * 2;
          const off: LngLat = [
            m.lngLat[0] + (Math.cos(a) * r) / (111320 * Math.cos((m.lngLat[1] * Math.PI) / 180)),
            m.lngLat[1] + (Math.sin(a) * r) / 110540,
          ];
          travelers.push({
            type: 'Feature',
            properties: {
              id: m.id,
              color: colors.get(m.id) ?? '#fff',
              name: names.get(m.id) ?? m.id,
              followed: m.id === propsRef.current.followTravelerId,
              missed: m.status === 'missed',
            },
            geometry: { type: 'Point', coordinates: off as unknown as number[] },
          });
        });
      }
      (map.getSource('travelers') as GeoJSONSource | undefined)?.setData({
        type: 'FeatureCollection',
        features: travelers,
      });
      (map.getSource('vehicles') as GeoJSONSource | undefined)?.setData({
        type: 'FeatureCollection',
        features: vehicles,
      });
      const now = performance.now();
      const follow = propsRef.current.followTravelerId;
      if (follow && now - lastFollow > 120) {
        lastFollow = now;
        const f = scene.travelers.find((x) => x.id === follow);
        if (f) {
          const c = map.getCenter();
          const k = reducedRef.current ? 1 : 0.25;
          map.jumpTo({
            center: [c.lng + (f.lngLat[0] - c.lng) * k, c.lat + (f.lngLat[1] - c.lat) * k],
          });
        }
      }
      if (now - lastSky > 500) {
        lastSky = now;
        const c = map.getCenter();
        const d = daylight(t, c.lng, c.lat);
        const mix = (a: number[], b: number[]) =>
          `rgb(${a.map((x, i) => Math.round(x + (b[i]! - x) * d)).join(',')})`;
        map.setSky({
          'sky-color': mix([8, 14, 36], [92, 160, 230]),
          'horizon-color': mix([40, 60, 120], [255, 214, 170]),
          'fog-color': mix([10, 23, 48], [180, 200, 230]),
          'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 0.8, 8, 0],
        });
      }
    };
    const schedule = () => {
      if (pending) return;
      pending = true;
      raf = requestAnimationFrame(draw);
    };
    draw();
    const unsub = props.clock.subscribe(schedule);
    map.on('zoom', schedule);
    return () => {
      unsub();
      map.off('zoom', schedule);
      cancelAnimationFrame(raf);
    };
  }, [ready, props.index, props.plan, props.clock]);

  return (
    <div className="absolute inset-0">
      <div
        ref={container}
        className="h-full w-full"
        role="application"
        aria-label="Trip map. Use the itinerary list for an accessible alternative."
      />
      {!ready && <MapLoading variant="map" label="Loading map…" />}
    </div>
  );
});
