import type { StyleSpecification } from 'maplibre-gl';

/**
 * Local, redistributable base style: Natural Earth (public domain) + OSM Jaipur extract (ODbL),
 * self-hosted glyphs (Noto Sans, OFL). No API key, works offline once cached.
 */
export const ATTRIBUTION_LOCAL =
  'Natural Earth · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors (ODbL)';
export const ATTRIBUTION_TERRAIN =
  'Terrain: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noreferrer">AWS Terrain Tiles</a> (Mapzen, SRTM, others)';

export const COLORS = {
  ocean: '#050d1d',
  oceanDeep: '#071022',
  land: '#22324f',
  landHigh: '#26375a',
  coast: '#4b6aa3',
  lake: '#0d1f3f',
  river: '#1f4f8f',
  road: '#33476f',
  roadMajor: '#4a6496',
  path: '#2a3a5e',
  building: '#27365a',
  park: '#183a33',
  city: '#ffc145',
  label: '#c9d2e8',
};

export function localStyle(
  origin: string,
  opts: { lowPower: boolean; buildings: boolean },
): StyleSpecification {
  const geo = (f: string) => `${origin}/geo/${f}`;
  const style: StyleSpecification = {
    version: 8,
    projection: { type: 'globe' },
    glyphs: `${origin}/fonts/{fontstack}/{range}.pbf`,
    sources: {
      land: { type: 'geojson', data: geo('land.geojson'), attribution: ATTRIBUTION_LOCAL },
      lakes: { type: 'geojson', data: geo('lakes.geojson') },
      rivers: { type: 'geojson', data: geo('rivers.geojson') },
      cities: { type: 'geojson', data: geo('cities.geojson') },
      'jp-areas': { type: 'geojson', data: geo('jaipur-areas.geojson') },
      'jp-roads': { type: 'geojson', data: geo('jaipur-roads.geojson') },
      ...(opts.buildings && !opts.lowPower
        ? { 'jp-buildings': { type: 'geojson' as const, data: geo('jaipur-buildings.geojson') } }
        : {}),
    },
    sky: {
      'sky-color': '#0b1a3a',
      'horizon-color': '#2a4a8a',
      'fog-color': '#0a1730',
      'sky-horizon-blend': 0.6,
      'horizon-fog-blend': 0.6,
      'fog-ground-blend': 0.4,
      'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 5, 0.8, 8, 0],
    },
    light: { anchor: 'map', position: [1.5, 210, 30], color: '#ffffff', intensity: 0.35 },
    layers: [
      { id: 'ocean', type: 'background', paint: { 'background-color': COLORS.ocean } },
      {
        id: 'land',
        type: 'fill',
        source: 'land',
        paint: {
          'fill-color': ['interpolate', ['linear'], ['zoom'], 2, COLORS.land, 10, COLORS.landHigh],
          'fill-antialias': true,
        },
      },
      {
        id: 'coast-glow',
        type: 'line',
        source: 'land',
        paint: {
          'line-color': COLORS.coast,
          'line-width': ['interpolate', ['linear'], ['zoom'], 1, 0.6, 6, 1.4],
          'line-blur': 1.2,
          'line-opacity': 0.8,
        },
      },
      { id: 'lakes', type: 'fill', source: 'lakes', paint: { 'fill-color': COLORS.lake } },
      {
        id: 'rivers',
        type: 'line',
        source: 'rivers',
        minzoom: 3,
        paint: {
          'line-color': COLORS.river,
          'line-width': ['interpolate', ['linear'], ['zoom'], 3, 0.4, 9, 2],
          'line-opacity': 0.7,
        },
      },
      {
        id: 'jp-park',
        type: 'fill',
        source: 'jp-areas',
        minzoom: 10,
        filter: ['==', ['get', 'k'], 'park'],
        paint: {
          'fill-color': COLORS.park,
          'fill-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0, 12, 0.9],
        },
      },
      {
        id: 'jp-water',
        type: 'fill',
        source: 'jp-areas',
        minzoom: 10,
        filter: ['==', ['get', 'k'], 'water'],
        paint: { 'fill-color': COLORS.lake },
      },
      {
        id: 'jp-paths',
        type: 'line',
        source: 'jp-roads',
        minzoom: 14,
        filter: ['==', ['get', 'c'], 'path'],
        paint: { 'line-color': COLORS.path, 'line-width': 1, 'line-dasharray': [2, 1.5] },
      },
      {
        id: 'jp-minor',
        type: 'line',
        source: 'jp-roads',
        minzoom: 12,
        filter: ['==', ['get', 'c'], 'minor'],
        paint: {
          'line-color': COLORS.road,
          'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 12, 0.4, 16, 4],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0, 13, 1],
        },
      },
      {
        id: 'jp-major',
        type: 'line',
        source: 'jp-roads',
        minzoom: 9,
        filter: ['!', ['in', ['get', 'c'], ['literal', ['minor', 'path']]]],
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': COLORS.roadMajor,
          'line-width': ['interpolate', ['exponential', 1.6], ['zoom'], 9, 0.4, 16, 7],
          'line-opacity': ['interpolate', ['linear'], ['zoom'], 9, 0, 10.5, 0.9],
        },
      },
      ...(opts.buildings && !opts.lowPower
        ? [
            {
              id: 'jp-buildings',
              type: 'fill-extrusion' as const,
              source: 'jp-buildings',
              minzoom: 14,
              paint: {
                'fill-extrusion-color': COLORS.building,
                'fill-extrusion-height': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  14,
                  0,
                  15,
                  ['get', 'h'],
                ] as unknown as number,
                'fill-extrusion-opacity': 0.85,
              },
            },
          ]
        : []),
      {
        id: 'city-glow',
        type: 'circle',
        source: 'cities',
        paint: {
          'circle-color': COLORS.city,
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            1,
            ['case', ['get', 'india'], 3, 1.5],
            6,
            ['case', ['get', 'india'], 9, 4],
          ],
          'circle-blur': 1,
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], 1, 0.55, 9, 0.15],
        },
      },
      {
        id: 'city-dot',
        type: 'circle',
        source: 'cities',
        paint: {
          'circle-color': '#fff3d6',
          'circle-radius': [
            'interpolate',
            ['linear'],
            ['zoom'],
            1,
            ['case', ['get', 'india'], 1.2, 0.6],
            6,
            2.2,
          ],
          'circle-opacity': ['interpolate', ['linear'], ['zoom'], 9, 1, 11, 0],
        } as never,
      },
      {
        id: 'city-label',
        type: 'symbol',
        source: 'cities',
        minzoom: 3.2,
        maxzoom: 10.5,
        filter: ['any', ['get', 'india'], ['>', ['get', 'pop'], 8000000]],
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': ['interpolate', ['linear'], ['zoom'], 3, 10, 8, 13],
          'text-offset': [0, 0.9],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: { 'text-color': COLORS.label, 'text-halo-color': '#070b16', 'text-halo-width': 1.4 },
      },
    ],
  };
  return style;
}

export const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

export function terrainSource(url: string) {
  return {
    type: 'raster-dem' as const,
    tiles: [url],
    tileSize: 256,
    encoding: 'terrarium' as const,
    maxzoom: 13,
    attribution: ATTRIBUTION_TERRAIN,
  };
}
