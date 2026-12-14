import type { LngLat, RouteGeometry } from '@roamtwice/domain';
import osmJson from './jaipur-routes.osm.json' with { type: 'json' };

/**
 * Route geometry for the Jaipur sample.
 * - City legs: shortest paths computed by scripts/geodata over an OpenStreetMap road
 *   extract (© OpenStreetMap contributors, ODbL). Regenerate with `pnpm geodata`.
 * - Intercity legs: labelled schematic corridors through real towns on the line. The local
 *   dataset contains no rail geometry, so these are approximations and are marked as such.
 */
const schematic = (
  id: string,
  mode: RouteGeometry['mode'],
  coordinates: LngLat[],
  note: string,
): RouteGeometry => ({
  id,
  mode,
  coordinates,
  geometrySource: 'schematic',
  provenance: {
    label: 'estimated',
    source: 'Schematic corridor through stations/towns on the line',
    note,
  },
});

const INTERCITY: RouteGeometry[] = [
  schematic(
    'r-delhi-jaipur-rail',
    'train',
    [
      [77.2197, 28.643],
      [77.1355, 28.5965],
      [77.0145, 28.488],
      [76.6197, 28.1895],
      [76.64, 27.8],
      [76.603, 27.553],
      [76.626, 27.237],
      [76.574, 27.056],
      [76.332, 26.888],
      [76.03, 26.87],
      [75.7878, 26.9196],
    ],
    'Approximate rail corridor via Rewari, Alwar, Bandikui and Dausa. Not surveyed track geometry.',
  ),
  schematic(
    'r-agra-jaipur-road',
    'bus',
    [
      [78.0006, 27.165],
      [77.785, 27.14],
      [77.66, 27.093],
      [77.49, 27.217],
      [77.2, 27.1],
      [76.93, 27.05],
      [76.62, 26.95],
      [76.332, 26.888],
      [75.99, 26.84],
      [75.8003, 26.9232],
    ],
    'Approximate NH21 road corridor via Bharatpur and Dausa.',
  ),
];

INTERCITY.push({
  ...INTERCITY[0]!,
  id: 'r-jaipur-delhi-rail',
  coordinates: [...INTERCITY[0]!.coordinates].reverse(),
});

interface OsmRouteFile {
  readonly generatedAt: string;
  readonly attribution: string;
  readonly routes: readonly {
    id: string;
    mode: RouteGeometry['mode'];
    coordinates: [number, number][];
    meters: number;
    fallback?: boolean;
  }[];
}

const osm = osmJson as unknown as OsmRouteFile;
const city: RouteGeometry[] = osm.routes.map((r) => ({
  id: r.id,
  mode: r.mode,
  coordinates: r.coordinates,
  geometrySource: r.fallback ? 'schematic' : 'osm',
  provenance: r.fallback
    ? {
        label: 'estimated',
        source: 'Straight-line placeholder (no OSM path found)',
        note: 'Regenerate with pnpm geodata.',
      }
    : {
        label: 'estimated',
        source: osm.attribution,
        retrievedAt: osm.generatedAt,
        note: `Shortest road/footpath over the local OSM extract, ${Math.round(r.meters)} m. Duration is the sample's planned value.`,
      },
}));

/** OSM-derived geometry replaces a schematic corridor with the same ID. */
const byId = new Map<string, RouteGeometry>(INTERCITY.map((r) => [r.id, r]));
for (const r of city) if (!(byId.has(r.id) && r.geometrySource !== 'osm')) byId.set(r.id, r);
export const JAIPUR_ROUTE_GEOMETRY: RouteGeometry[] = [...byId.values()];
