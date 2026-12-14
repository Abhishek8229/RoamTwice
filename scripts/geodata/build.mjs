#!/usr/bin/env node
/**
 * Reproducible geodata build for the local, redistributable map + route dataset.
 *
 *   pnpm geodata            # uses cached downloads in scripts/geodata/.cache when present
 *   pnpm geodata --refresh  # re-downloads
 *
 * Sources (see docs/API_RESEARCH.md):
 *   - Natural Earth (public domain): land, lakes, rivers, populated places.
 *     International boundary lines are deliberately NOT drawn (disputed-border sensitivity).
 *   - OpenStreetMap via Overpass API (© OpenStreetMap contributors, ODbL 1.0):
 *     Jaipur roads/buildings/water for the street-level sample and shortest-path routes,
 *     Delhi–Jaipur rail and Agra–Jaipur road corridors for intercity legs.
 * Outputs:
 *   apps/web/public/geo/*.geojson
 *   packages/fixtures/src/geo/jaipur-routes.osm.json
 */
import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CACHE = join(ROOT, 'scripts', 'geodata', '.cache');
const WEB_GEO = join(ROOT, 'apps', 'web', 'public', 'geo');
const FIXTURE_GEO = join(ROOT, 'packages', 'fixtures', 'src', 'geo');
const REFRESH = process.argv.includes('--refresh');
const NE_BASE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson';
const UA = 'RoamTwice-geodata/0.1 (+https://github.com/Abhishek8229/RoamTwice)';

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

async function cached(name, fetcher) {
  await mkdir(CACHE, { recursive: true });
  const file = join(CACHE, name);
  if (!REFRESH && (await exists(file))) return JSON.parse(await readFile(file, 'utf8'));
  console.log(`  downloading ${name} …`);
  const data = await fetcher();
  await writeFile(file, JSON.stringify(data));
  return data;
}

async function getJson(url) {
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

const OVERPASS_MIRRORS = process.env.OVERPASS_URL
  ? [process.env.OVERPASS_URL]
  : [
      'https://overpass.kumi.systems/api/interpreter',
      'https://overpass.private.coffee/api/interpreter',
      'https://overpass-api.de/api/interpreter',
    ];

async function overpass(query) {
  for (let attempt = 1; attempt <= 6; attempt++) {
    const url = OVERPASS_MIRRORS[(attempt - 1) % OVERPASS_MIRRORS.length];
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'user-agent': UA,
          accept: 'application/json',
        },
        body: new URLSearchParams({ data: query }),
      });
      const text = await res.text();
      if (res.ok && text.trimStart().startsWith('{')) {
        const json = JSON.parse(text);
        if (json.remark && /error|timed out/i.test(json.remark)) throw new Error(json.remark);
        return json;
      }
      console.warn(
        `  overpass ${url} attempt ${attempt}: ${res.status} ${text.replace(/\s+/g, ' ').slice(0, 200)}`,
      );
    } catch (err) {
      console.warn(`  overpass ${url} attempt ${attempt}: ${err.message}`);
    }
    await new Promise((r) => setTimeout(r, 4000 * attempt));
  }
  throw new Error('Overpass unavailable');
}

const round = (n, d = 5) => Math.round(n * 10 ** d) / 10 ** d;
const roundCoords = (c, d) =>
  typeof c[0] === 'number' ? [round(c[0], d), round(c[1], d)] : c.map((x) => roundCoords(x, d));

function haversine(a, b) {
  const R = 6371008.8;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLng = toRad(b[0] - a[0]);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

/** Douglas–Peucker in a local equirectangular projection (metres). */
function simplify(coords, tolM) {
  if (coords.length <= 2) return coords;
  const lat0 = (coords[0][1] * Math.PI) / 180;
  const P = coords.map(([x, y]) => [x * 111320 * Math.cos(lat0), y * 110540]);
  const keep = new Uint8Array(coords.length);
  keep[0] = keep[coords.length - 1] = 1;
  const stack = [[0, coords.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = 0;
    let idx = -1;
    const [ax, ay] = P[a];
    const [bx, by] = P[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy || 1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = P[i];
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
      if (d > max) {
        max = d;
        idx = i;
      }
    }
    if (max > tolM && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return coords.filter((_, i) => keep[i]);
}

function fc(features) {
  return { type: 'FeatureCollection', features };
}

async function writeGeo(name, data) {
  await mkdir(WEB_GEO, { recursive: true });
  const body = JSON.stringify(data);
  await writeFile(join(WEB_GEO, name), body);
  console.log(`  wrote public/geo/${name} (${(body.length / 1024).toFixed(0)} KiB)`);
}

// ---------------------------------------------------------------- Natural Earth
async function naturalEarth() {
  console.log('Natural Earth (public domain)');
  const land = await cached('ne_50m_land.json', () => getJson(`${NE_BASE}/ne_50m_land.geojson`));
  const lakes = await cached('ne_50m_lakes.json', () => getJson(`${NE_BASE}/ne_50m_lakes.geojson`));
  const rivers = await cached('ne_50m_rivers.json', () =>
    getJson(`${NE_BASE}/ne_50m_rivers_lake_centerlines.geojson`),
  );
  const places = await cached('ne_10m_places.json', () =>
    getJson(`${NE_BASE}/ne_10m_populated_places_simple.geojson`),
  );
  const strip = (f, props = {}) => ({
    type: 'Feature',
    properties: props,
    geometry: { type: f.geometry.type, coordinates: roundCoords(f.geometry.coordinates, 3) },
  });
  await writeGeo('land.geojson', fc(land.features.map((f) => strip(f))));
  await writeGeo(
    'lakes.geojson',
    fc(lakes.features.map((f) => strip(f, { name: f.properties.name ?? null }))),
  );
  await writeGeo(
    'rivers.geojson',
    fc(
      rivers.features
        .filter((f) => (f.properties.scalerank ?? 9) <= 6)
        .map((f) => strip(f, { name: f.properties.name ?? null })),
    ),
  );
  const cities = places.features
    .filter((f) => {
      const p = f.properties;
      const pop = p.pop_max ?? 0;
      return (p.adm0name === 'India' && pop >= 150000) || pop >= 4000000 || p.adm0cap === 1;
    })
    .map((f) => ({
      type: 'Feature',
      properties: {
        name: f.properties.name,
        country: f.properties.adm0name,
        pop: f.properties.pop_max,
        capital: f.properties.adm0cap === 1,
        india: f.properties.adm0name === 'India',
      },
      geometry: { type: 'Point', coordinates: roundCoords(f.geometry.coordinates, 3) },
    }));
  await writeGeo('cities.geojson', fc(cities));
}

// ---------------------------------------------------------------- OSM graph helpers
function buildGraph(osm, accept) {
  const nodes = new Map();
  for (const el of osm.elements) if (el.type === 'node') nodes.set(el.id, [el.lon, el.lat]);
  const adj = new Map();
  const addEdge = (a, b, w) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a).push([b, w]);
  };
  for (const el of osm.elements) {
    if (el.type !== 'way' || !el.nodes) continue;
    const rule = accept(el.tags ?? {});
    if (!rule) continue;
    for (let i = 0; i + 1 < el.nodes.length; i++) {
      const a = el.nodes[i];
      const b = el.nodes[i + 1];
      const pa = nodes.get(a);
      const pb = nodes.get(b);
      if (!pa || !pb) continue;
      const w = haversine(pa, pb) * (rule.cost ?? 1);
      if (rule.oneway !== -1) addEdge(a, b, w);
      if (rule.oneway !== 1) addEdge(b, a, w);
    }
  }
  return { nodes, adj };
}

function nearestNode(graph, p) {
  let best = null;
  let bestD = Infinity;
  for (const id of graph.adj.keys()) {
    const d = haversine(graph.nodes.get(id), p);
    if (d < bestD) {
      bestD = d;
      best = id;
    }
  }
  return { id: best, dist: bestD };
}

function dijkstra(graph, src, dst) {
  const dist = new Map([[src, 0]]);
  const prev = new Map();
  // Binary heap
  const heap = [[0, src]];
  const push = (x) => {
    heap.push(x);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  while (heap.length) {
    const [d, u] = pop();
    if (u === dst) break;
    if (d > (dist.get(u) ?? Infinity)) continue;
    for (const [v, w] of graph.adj.get(u) ?? []) {
      const nd = d + w;
      if (nd < (dist.get(v) ?? Infinity)) {
        dist.set(v, nd);
        prev.set(v, u);
        push([nd, v]);
      }
    }
  }
  if (!dist.has(dst)) return null;
  const path = [dst];
  while (path[path.length - 1] !== src) path.push(prev.get(path[path.length - 1]));
  path.reverse();
  const coords = path.map((id) => graph.nodes.get(id));
  let meters = 0;
  for (let i = 1; i < coords.length; i++) meters += haversine(coords[i - 1], coords[i]);
  return { coords, meters };
}

const CAR = new Set([
  'motorway',
  'motorway_link',
  'trunk',
  'trunk_link',
  'primary',
  'primary_link',
  'secondary',
  'secondary_link',
  'tertiary',
  'tertiary_link',
  'unclassified',
  'residential',
  'living_street',
  'service',
  'road',
]);
const FOOT = new Set([...CAR, 'footway', 'pedestrian', 'path', 'steps', 'track', 'corridor']);
FOOT.delete('motorway');
FOOT.delete('motorway_link');

function carRule(tags) {
  const h = tags.highway;
  if (!CAR.has(h)) return null;
  if (tags.access === 'private' || tags.access === 'no' || tags.motor_vehicle === 'no') return null;
  if (h === 'service' && (tags.service === 'parking_aisle' || tags.service === 'driveway'))
    return null;
  const oneway =
    tags.oneway === 'yes' || tags.oneway === '1' || tags.junction === 'roundabout'
      ? 1
      : tags.oneway === '-1'
        ? -1
        : 0;
  const cost =
    {
      motorway: 0.6,
      trunk: 0.7,
      primary: 0.8,
      secondary: 0.9,
      tertiary: 1,
      residential: 1.25,
      service: 1.6,
      unclassified: 1.1,
      living_street: 1.5,
    }[h.replace('_link', '')] ?? 1.2;
  return { oneway, cost };
}

function footRule(tags) {
  if (!FOOT.has(tags.highway)) return null;
  if (tags.foot === 'no' || tags.access === 'private') return null;
  return { oneway: 0, cost: tags.highway === 'trunk' || tags.highway === 'primary' ? 1.15 : 1 };
}

// ---------------------------------------------------------------- Jaipur city
const JAIPUR_BBOX = [26.84, 75.765, 26.995, 75.875]; // s, w, n, e
const CORE_BBOX = [26.91, 75.805, 26.935, 75.835];

const PLACES = {
  'jaipur-junction': [75.7878, 26.9196],
  'sindhi-camp': [75.8003, 26.9232],
  stay: [75.7935, 26.9302],
  'origin-jaipur': [75.8235, 26.853],
  'amber-lunch': [75.8486, 26.9822],
  'amber-fort': [75.8513, 26.9855],
  nahargarh: [75.8155, 26.9373],
  'mi-road-dinner': [75.8066, 26.9163],
  'hawa-mahal': [75.8267, 26.9239],
  'old-city-lunch': [75.8178, 26.9214],
  'johari-bazaar': [75.8262, 26.9183],
  'rooftop-cafe': [75.8268, 26.9188],
};

const CITY_ROUTES = [
  ['r-station-stay', 'cab', 'jaipur-junction', 'stay'],
  ['r-busstand-stay', 'cab', 'sindhi-camp', 'stay'],
  ['r-local-stay', 'auto', 'origin-jaipur', 'stay'],
  ['r-stay-amber', 'cab', 'stay', 'amber-lunch'],
  ['r-amber-nahargarh', 'cab', 'amber-fort', 'nahargarh'],
  ['r-nahargarh-dinner', 'cab', 'nahargarh', 'mi-road-dinner'],
  ['r-dinner-stay', 'cab', 'mi-road-dinner', 'stay'],
  ['r-stay-hawa', 'cab', 'stay', 'hawa-mahal'],
  ['r-hawa-oldcity', 'cab', 'hawa-mahal', 'old-city-lunch'],
  ['r-oldcity-bazaar', 'walk', 'old-city-lunch', 'johari-bazaar'],
  ['r-cafe-station', 'cab', 'rooftop-cafe', 'jaipur-junction'],
  ['r-bazaar-station', 'cab', 'johari-bazaar', 'jaipur-junction'],
  ['r-bazaar-cafe', 'walk', 'johari-bazaar', 'rooftop-cafe'],
  ['r-lunch-fort', 'walk', 'amber-lunch', 'amber-fort'],
];

async function jaipur() {
  console.log('OpenStreetMap — Jaipur (ODbL)');
  const [s, w, n, e] = JAIPUR_BBOX;
  const roads = await cached('osm_jaipur_roads.json', () =>
    overpass(
      `[out:json][timeout:180];way["highway"](${s},${w},${n},${e});(._;>;);out skel qt;way["highway"](${s},${w},${n},${e});out tags qt;`,
    ),
  );
  // Merge tags (second statement) into skeleton ways.
  const tagsById = new Map();
  for (const el of roads.elements) if (el.type === 'way' && el.tags) tagsById.set(el.id, el.tags);
  const waysSeen = new Map();
  for (const el of roads.elements) {
    if (el.type !== 'way') continue;
    const prev = waysSeen.get(el.id) ?? {};
    waysSeen.set(el.id, {
      ...prev,
      ...el,
      tags: tagsById.get(el.id) ?? prev.tags,
      nodes: el.nodes ?? prev.nodes,
    });
  }
  const merged = {
    elements: [...roads.elements.filter((x) => x.type === 'node'), ...waysSeen.values()],
  };
  const car = buildGraph(merged, carRule);
  const foot = buildGraph(merged, footRule);
  console.log(`  graph: ${car.adj.size} car nodes, ${foot.adj.size} foot nodes`);

  const routes = [];
  for (const [id, mode, from, to] of CITY_ROUTES) {
    const g = mode === 'walk' ? foot : car;
    const a = nearestNode(g, PLACES[from]);
    const b = nearestNode(g, PLACES[to]);
    const r = a.id && b.id ? dijkstra(g, a.id, b.id) : null;
    if (!r) {
      console.warn(`  no OSM path for ${id}; writing labelled straight-line fallback`);
      routes.push({
        id,
        mode,
        coordinates: [PLACES[from], PLACES[to]],
        meters: haversine(PLACES[from], PLACES[to]),
        fallback: true,
      });
      continue;
    }
    const coords = [PLACES[from], ...simplify(r.coords, 4), PLACES[to]].map((c) => [
      round(c[0], 5),
      round(c[1], 5),
    ]);
    routes.push({ id, mode, coordinates: coords, meters: Math.round(r.meters + a.dist + b.dist) });
    console.log(`  ${id}: ${(r.meters / 1000).toFixed(2)} km, ${coords.length} pts`);
  }

  // Display layer: major roads across the city, all roads in the old-city core.
  const MAJOR = new Set([
    'motorway',
    'trunk',
    'primary',
    'secondary',
    'tertiary',
    'motorway_link',
    'trunk_link',
    'primary_link',
    'secondary_link',
  ]);
  const inCore = (c) =>
    c[1] >= CORE_BBOX[0] && c[1] <= CORE_BBOX[2] && c[0] >= CORE_BBOX[1] && c[0] <= CORE_BBOX[3];
  const nodeCoord = new Map(
    merged.elements.filter((x) => x.type === 'node').map((x) => [x.id, [x.lon, x.lat]]),
  );
  const roadFeatures = [];
  for (const way of waysSeen.values()) {
    const h = way.tags?.highway;
    if (!h || !way.nodes) continue;
    const coords = way.nodes.map((id) => nodeCoord.get(id)).filter(Boolean);
    if (coords.length < 2) continue;
    const major = MAJOR.has(h);
    if (!major && !(CAR.has(h) || FOOT.has(h))) continue;
    if (!major && !coords.some(inCore)) {
      if (!['residential', 'unclassified'].includes(h)) continue;
    }
    const cls = major ? h.replace('_link', '') : FOOT.has(h) && !CAR.has(h) ? 'path' : 'minor';
    roadFeatures.push({
      type: 'Feature',
      properties: { c: cls },
      geometry: {
        type: 'LineString',
        coordinates: simplify(coords, 3).map((c) => [round(c[0], 5), round(c[1], 5)]),
      },
    });
  }
  await writeGeo('jaipur-roads.geojson', fc(roadFeatures));

  const [cs, cw, cn, ce] = CORE_BBOX;
  let bld = { elements: [] };
  try {
    bld = await cached('osm_jaipur_core_buildings.json', () =>
      overpass(`[out:json][timeout:180];(way["building"](${cs},${cw},${cn},${ce}););out geom qt;`),
    );
  } catch (err) {
    console.warn(`  buildings skipped: ${err.message}`);
  }
  const buildings = [];
  for (const el of bld.elements) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 4) continue;
    const ring = el.geometry.map((g) => [round(g.lon, 6), round(g.lat, 6)]);
    const levels = Number(el.tags?.['building:levels']);
    const height = Number(el.tags?.height);
    // Deterministic default height (two to four storeys) when OSM has no data; flagged in properties.
    const fallback = 6 + (el.id % 5) * 1.6;
    const h = Number.isFinite(height) ? height : Number.isFinite(levels) ? levels * 3.2 : fallback;
    buildings.push({
      type: 'Feature',
      properties: {
        h: Math.round(h * 10) / 10,
        est: !(Number.isFinite(height) || Number.isFinite(levels)),
      },
      geometry: { type: 'Polygon', coordinates: [ring] },
    });
  }
  await writeGeo('jaipur-buildings.geojson', fc(buildings));

  let water = { elements: [] };
  try {
    water = await cached('osm_jaipur_water.json', () =>
      overpass(
        `[out:json][timeout:120];(way["natural"="water"](${s},${w},${n},${e});way["leisure"="park"](${s},${w},${n},${e}););out geom qt;`,
      ),
    );
  } catch (err) {
    console.warn(`  water/parks skipped: ${err.message}`);
  }
  const waterF = [];
  for (const el of water.elements) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 4) continue;
    const ring = simplify(
      el.geometry.map((g) => [g.lon, g.lat]),
      3,
    ).map((c) => [round(c[0], 5), round(c[1], 5)]);
    if (ring.length < 4) continue;
    waterF.push({
      type: 'Feature',
      properties: { k: el.tags?.natural === 'water' ? 'water' : 'park' },
      geometry: { type: 'Polygon', coordinates: [ring] },
    });
  }
  await writeGeo('jaipur-areas.geojson', fc(waterF));
  return routes;
}

// ---------------------------------------------------------------- Intercity corridors
async function intercity() {
  console.log('OpenStreetMap — intercity corridors (ODbL)');
  const out = [];
  try {
    const rail = await cached('osm_rail_delhi_jaipur.json', () =>
      overpass(
        `[out:json][timeout:240];way["railway"="rail"]["usage"="main"](26.8,75.7,28.75,77.35);(._;>;);out skel qt;`,
      ),
    );
    const g = buildGraph(rail, () => ({ oneway: 0, cost: 1 }));
    const a = nearestNode(g, [77.2197, 28.643]);
    const b = nearestNode(g, [75.7878, 26.9196]);
    const r = a.id && b.id && a.dist < 1500 && b.dist < 1500 ? dijkstra(g, a.id, b.id) : null;
    if (r) {
      const coords = simplify(r.coords, 40).map((c) => [round(c[0], 5), round(c[1], 5)]);
      out.push({
        id: 'r-delhi-jaipur-rail',
        mode: 'train',
        coordinates: coords,
        meters: Math.round(r.meters),
      });
      out.push({
        id: 'r-jaipur-delhi-rail',
        mode: 'train',
        coordinates: [...coords].reverse(),
        meters: Math.round(r.meters),
      });
      console.log(`  rail Delhi–Jaipur: ${(r.meters / 1000).toFixed(0)} km, ${coords.length} pts`);
    } else console.warn('  rail path not found; schematic corridor remains');
  } catch (err) {
    console.warn(`  rail corridor skipped: ${err.message}`);
  }
  try {
    const road = await cached('osm_road_agra_jaipur.json', () =>
      overpass(
        `[out:json][timeout:240];way["highway"~"^(motorway|trunk|primary)(_link)?$"](26.75,75.7,27.35,78.1);(._;>;);out skel qt;`,
      ),
    );
    const g = buildGraph(road, () => ({ oneway: 0, cost: 1 }));
    const a = nearestNode(g, [78.0006, 27.165]);
    const b = nearestNode(g, [75.8003, 26.9232]);
    const r = a.id && b.id ? dijkstra(g, a.id, b.id) : null;
    if (r) {
      const coords = [[78.0006, 27.165], ...simplify(r.coords, 40), [75.8003, 26.9232]].map((c) => [
        round(c[0], 5),
        round(c[1], 5),
      ]);
      out.push({
        id: 'r-agra-jaipur-road',
        mode: 'bus',
        coordinates: coords,
        meters: Math.round(r.meters),
      });
      console.log(`  road Agra–Jaipur: ${(r.meters / 1000).toFixed(0)} km, ${coords.length} pts`);
    }
  } catch (err) {
    console.warn(`  road corridor skipped: ${err.message}`);
  }
  return out;
}

async function main() {
  await naturalEarth();
  const city = await jaipur();
  const inter = await intercity();
  const file = {
    generatedAt: new Date().toISOString().slice(0, 10) + 'T00:00:00Z',
    attribution:
      'Route geometry derived from OpenStreetMap data, © OpenStreetMap contributors (ODbL 1.0)',
    routes: [...city, ...inter],
  };
  await mkdir(FIXTURE_GEO, { recursive: true });
  await writeFile(
    join(FIXTURE_GEO, 'jaipur-routes.osm.json'),
    JSON.stringify(file, null, 0) + '\n',
  );
  console.log(
    `wrote packages/fixtures/src/geo/jaipur-routes.osm.json (${file.routes.length} routes)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
