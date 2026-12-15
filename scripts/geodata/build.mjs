#!/usr/bin/env node
/**
 * Reproducible geodata build for the local, redistributable map + route dataset.
 *
 *   pnpm geodata            # uses cached downloads in scripts/geodata/.cache when present
 *   pnpm geodata --refresh  # re-downloads
 *   pnpm geodata --only=catalog  # one step only (naturalearth | routes | catalog)
 *
 * Sources (see docs/API_RESEARCH.md):
 *   - Natural Earth (public domain): land, lakes, rivers, populated places.
 *     International boundary lines are deliberately NOT drawn (disputed-border sensitivity).
 *   - OpenStreetMap via Overpass API (© OpenStreetMap contributors, ODbL 1.0):
 *     Jaipur roads/buildings/water for the street-level sample and shortest-path routes,
 *     Delhi–Jaipur rail and Agra–Jaipur road corridors for intercity legs, and the named POIs
 *     (sights, viewpoints, food) of the destination catalog (CATALOG_DESTINATIONS below).
 * Outputs:
 *   apps/web/public/geo/*.geojson
 *   packages/fixtures/src/geo/jaipur-routes.osm.json
 *   packages/fixtures/src/generated/catalog.json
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
      'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    ];

async function overpass(query, { timeoutMs } = {}) {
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
        signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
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

// ---------------------------------------------------------------- Destination POI catalog
const CATALOG_FILE = join(ROOT, 'packages', 'fixtures', 'src', 'generated', 'catalog.json');

/** bbox = [south, west, north, east]; town plus close surroundings. */
const CATALOG_DESTINATIONS = [
  { id: 'jaipur', name: 'Jaipur', bbox: [26.84, 75.74, 27.0, 75.89] },
  { id: 'rishikesh', name: 'Rishikesh', bbox: [30.06, 78.25, 30.16, 78.36] },
  { id: 'mussoorie', name: 'Mussoorie', bbox: [30.42, 77.97, 30.5, 78.12] },
  // Parvati valley around Kasol, including Manikaran.
  { id: 'kasol', name: 'Kasol', bbox: [31.98, 77.28, 32.05, 77.4] },
  // Manali town, Old Manali, Vashisht and up to Solang.
  { id: 'manali', name: 'Manali', bbox: [32.2, 77.13, 32.33, 77.23] },
  { id: 'udaipur', name: 'Udaipur', bbox: [24.53, 73.62, 24.65, 73.76] },
  // Ghats, old city, BHU, Ramnagar Fort and Sarnath.
  { id: 'varanasi', name: 'Varanasi', bbox: [25.25, 82.94, 25.39, 83.06] },
  // Taj Mahal, Agra Fort, Itimad-ud-Daulah, Mehtab Bagh and Sikandra.
  { id: 'agra', name: 'Agra', bbox: [27.12, 77.93, 27.24, 78.08] },
  // `name` is what travelers type (it matches the intake parser's destination list); `places` are
  // the OSM place names used to find the stay-area centre when they differ from `name`.
  // North Goa: Panaji, Old Goa, Fort Aguada and the Candolim–Calangute–Baga–Anjuna–Vagator coast.
  { id: 'goa', name: 'Goa', places: ['Panaji', 'Panjim'], bbox: [15.45, 73.72, 15.62, 73.93] },
  // Fort Kochi, Mattancherry and Ernakulam.
  { id: 'kochi', name: 'Kochi', places: ['Kochi', 'Cochin'], bbox: [9.9, 76.22, 10.03, 76.33] },
  // Munnar town, tea estates, Mattupetty and Eravikulam (Rajamala).
  { id: 'munnar', name: 'Munnar', bbox: [10.0, 76.98, 10.2, 77.15] },
  // Alappuzha town, beach and the Punnamada / Vembanad backwaters.
  {
    id: 'alleppey',
    name: 'Alleppey',
    places: ['Alappuzha', 'Alleppey'],
    bbox: [9.43, 76.29, 9.56, 76.42],
  },
  // Ooty town, lake, botanical garden and Doddabetta.
  {
    id: 'ooty',
    name: 'Ooty',
    places: ['Ooty', 'Udhagamandalam'],
    bbox: [11.35, 76.62, 11.47, 76.78],
  },
  // Mysuru city, Chamundi Hill, Srirangapatna and Brindavan Gardens.
  {
    id: 'mysuru',
    name: 'Mysuru',
    places: ['Mysuru', 'Mysore'],
    bbox: [12.24, 76.56, 12.44, 76.72],
  },
  // Hampi ruins, Kamalapura and Anegundi across the Tungabhadra.
  { id: 'hampi', name: 'Hampi', bbox: [15.29, 76.42, 15.37, 76.51] },
  // Puducherry town and Auroville.
  {
    id: 'pondicherry',
    name: 'Pondicherry',
    places: ['Puducherry', 'Pondicherry'],
    bbox: [11.88, 79.76, 12.03, 79.87],
  },
  // Darjeeling town, Ghoom, Batasia Loop and Tiger Hill.
  { id: 'darjeeling', name: 'Darjeeling', bbox: [26.98, 88.22, 27.08, 88.31] },
  // Gangtok, Enchey, Hanuman Tok and Rumtek.
  { id: 'gangtok', name: 'Gangtok', bbox: [27.27, 88.54, 27.39, 88.66] },
  // Shimla, Mashobra and Kufri.
  { id: 'shimla', name: 'Shimla', bbox: [31.06, 77.1, 31.14, 77.28] },
  // Dharamshala, McLeod Ganj, Bhagsu, Naddi and Norbulingka.
  {
    id: 'dharamshala',
    name: 'Dharamshala',
    places: ['Dharamshala', 'Dharamsala'],
    bbox: [32.17, 76.27, 32.28, 76.37],
  },
  // Golden Temple and the walled city (Wagah border is 30 km out and not included).
  { id: 'amritsar', name: 'Amritsar', bbox: [31.58, 74.82, 31.69, 74.93] },
  // Mehrangarh, Umaid Bhawan and Mandore.
  { id: 'jodhpur', name: 'Jodhpur', bbox: [26.2, 72.97, 26.37, 73.1] },
  // Fort, Gadisar Lake and Bada Bagh (Sam dunes are 40 km out and not included).
  { id: 'jaisalmer', name: 'Jaisalmer', bbox: [26.87, 70.86, 26.97, 70.96] },
  { id: 'pushkar', name: 'Pushkar', bbox: [26.45, 74.5, 26.52, 74.6] },
  // Western, Eastern and Southern temple groups.
  { id: 'khajuraho', name: 'Khajuraho', bbox: [24.8, 79.88, 24.9, 80.0] },
  // Leh town, Shanti Stupa, Spituk and Thiksey.
  { id: 'leh', name: 'Leh', bbox: [34.04, 77.5, 34.2, 77.7] },
  // South Mumbai: Colaba, Fort, Marine Drive, Malabar Hill and Worli. The OSM city node sits in
  // Sion, outside this box, so the stay area is the box centre (Mumbai Central).
  { id: 'mumbai', name: 'Mumbai', bbox: [18.89, 72.79, 19.05, 72.87] },
  // Central Bengaluru: Cubbon Park, Lalbagh, Bangalore Palace, Basavanagudi, ISKCON.
  {
    id: 'bengaluru',
    name: 'Bengaluru',
    places: ['Bengaluru', 'Bangalore'],
    bbox: [12.91, 77.53, 13.04, 77.65],
  },
  // Charminar old city, Golconda, Qutb Shahi tombs and Hussain Sagar.
  { id: 'hyderabad', name: 'Hyderabad', bbox: [17.33, 78.38, 17.45, 78.51] },
  // Central Kolkata from Kalighat to Dakshineswar and Belur Math.
  { id: 'kolkata', name: 'Kolkata', bbox: [22.5, 88.3, 22.67, 88.4] },
  // Central Chennai: Fort St George, Marina, Mylapore, Besant Nagar and Guindy.
  { id: 'chennai', name: 'Chennai', bbox: [12.98, 80.2, 13.11, 80.3] },
  // Mahabaleshwar plateau points, Venna Lake, Pratapgad and Panchgani (most mapped places to eat).
  { id: 'mahabaleshwar', name: 'Mahabaleshwar', bbox: [17.88, 73.56, 17.99, 73.83] },
  // Madikeri and surroundings (Abbey Falls, Raja's Seat).
  {
    id: 'coorg',
    name: 'Coorg',
    places: ['Madikeri', 'Mercara'],
    bbox: [12.36, 75.66, 12.49, 75.8],
  },
];
const MOUNTAIN_DESTINATIONS = new Set([
  'rishikesh',
  'mussoorie',
  'kasol',
  'manali',
  'munnar',
  'ooty',
  'darjeeling',
  'gangtok',
  'shimla',
  'dharamshala',
  'leh',
  'mahabaleshwar',
  'coorg',
]);
const CATALOG_LIMIT = 35;
const FOOD_MAX = 8;
const FOOD_MIN = 4;
const OUTDOOR_MIN = 2;
/** Soft cap per category so e.g. dozens of mapped viewpoints do not crowd out everything else. */
const CATEGORY_SOFT_MAX = 12;
const NOT_A_SIGHT_LEISURE = new Set([
  'resort',
  'swimming_pool',
  'stadium',
  'sports_centre',
  'fitness_centre',
  'pitch',
]);
/** Individually reviewed OSM elements that are not places to visit (spam, vandalism). */
const EXCLUDED_OSM = new Set([
  // A US beauty business (address in Tempe, Arizona) mapped as a park in Amritsar.
  'node/5956566634',
]);
/** A bare named park (no wiki link, hours or tourism tag): a neighbourhood park, used only to fill. */
const neighbourhoodPark = (t) =>
  t.leisure === 'park' &&
  !(t.wikidata || t.wikipedia || t.wikimedia_commons || t.opening_hours || t.tourism || t.historic);

/** OSM place names that identify the destination's own town (stay-area centre). */
const placeNames = (dest) => dest.places ?? [dest.name];

function poiQuery([s, w, n, e], names) {
  const nameRe = names.map((x) => x.replace(/[^A-Za-z ]/g, '')).join('|');
  return `[out:json][timeout:100][bbox:${s},${w},${n},${e}];
(
  nwr["tourism"~"^(attraction|viewpoint|museum|gallery|zoo|theme_park)$"]["name"];
  nwr["historic"~"^(fort|castle|palace|monument|memorial|temple|archaeological_site|ruins)$"]["name"];
  nwr["amenity"="place_of_worship"]["name"];
  nwr["leisure"~"^(park|garden|nature_reserve)$"]["name"];
  nwr["natural"~"^(peak|waterfall|beach|hot_spring)$"]["name"];
  nwr["waterway"="waterfall"]["name"];
  nwr["man_made"="pier"]["name"~"ghat",i];
  nwr["bridge"]["name"]["wikidata"];
  nwr["amenity"~"^(restaurant|cafe)$"]["name"]["cuisine"];
  nwr["amenity"~"^(restaurant|cafe)$"]["name"]["wikidata"];
  nwr["amenity"~"^(restaurant|cafe)$"]["name"]["opening_hours"];
  nwr["shop"="mall"]["name"];
  nwr["amenity"="marketplace"]["name"];
  node["place"~"^(city|town|village)$"]["name"~"${nameRe}",i];
);
out tags center qt;`;
}

const WORSHIP_CATEGORY = {
  hindu: 'temple',
  jain: 'temple',
  buddhist: 'temple',
  muslim: 'mosque',
  sikh: 'gurdwara',
  christian: 'church',
};
const CASTLE_CATEGORY = {
  palace: 'palace',
  stately: 'palace',
  fortress: 'fort',
  defensive: 'fort',
};
const label = (v) => v.replace(/_/g, ' ');

/** Classify OSM tags into kind / category / interest tags; null when not catalog-worthy. */
function classifyPoi(t, mountain) {
  const worship =
    t.amenity === 'place_of_worship' ? (WORSHIP_CATEGORY[t.religion] ?? 'place of worship') : null;
  const culture = (category) => ({
    kind: 'attraction',
    category,
    tags: worship || category === 'temple' ? ['culture', 'peaceful'] : ['culture'],
  });
  const view = (category) => ({
    kind: 'viewpoint',
    category,
    // "mountains" only where there are mountains (a Taj Mahal viewpoint is not a mountain view).
    tags:
      mountain || category === 'peak'
        ? ['mountains', 'nature', 'peaceful']
        : ['nature', 'peaceful'],
  });
  const waterfall = t.natural === 'waterfall' || t.waterway === 'waterfall';
  if (t.tourism === 'viewpoint' && !waterfall) return view('viewpoint');
  if (t.natural === 'peak') return view('peak');
  if (worship) return culture(worship);
  if (t.historic === 'castle') return culture(CASTLE_CATEGORY[t.castle_type] ?? 'castle');
  if (t.historic === 'fort' || t.historic === 'palace') return culture(t.historic);
  if (t.tourism === 'museum' || t.tourism === 'gallery') return culture(t.tourism);
  if (t.tourism === 'zoo') return { kind: 'attraction', category: 'zoo', tags: ['nature'] };
  if (t.tourism === 'theme_park')
    return { kind: 'attraction', category: 'theme park', tags: ['adventure'] };
  if (t.historic && t.historic !== 'yes') return culture(label(t.historic));
  if (waterfall)
    return { kind: 'outdoor', category: 'waterfall', tags: ['nature', 'peaceful', 'adventure'] };
  if (t.natural === 'hot_spring')
    return { kind: 'outdoor', category: 'hot spring', tags: ['nature', 'peaceful'] };
  if (t.natural === 'beach') return { kind: 'outdoor', category: 'beach', tags: ['beach'] };
  if (['park', 'garden', 'nature_reserve'].includes(t.leisure)) {
    const tags = ['nature', 'peaceful'];
    if (mountain && t.leisure === 'nature_reserve') tags.push('mountains');
    return { kind: 'outdoor', category: label(t.leisure), tags };
  }
  if (t.amenity === 'restaurant') return { kind: 'food', category: 'restaurant', tags: ['food'] };
  if (t.amenity === 'cafe') return { kind: 'cafe', category: 'cafe', tags: ['food'] };
  if (t.amenity === 'marketplace')
    return { kind: 'market', category: 'market', tags: ['shopping'] };
  if (t.shop === 'mall') return { kind: 'market', category: 'mall', tags: ['shopping'] };
  if (t.man_made === 'pier' && /ghat/i.test(t.name ?? ''))
    return { kind: 'attraction', category: 'ghat', tags: ['culture', 'peaceful'] };
  if (t.tourism === 'attraction' && /\bghat\b/i.test(t.name ?? ''))
    return { kind: 'attraction', category: 'ghat', tags: ['culture', 'peaceful'] };
  if (t.tourism === 'attraction') return culture(t.historic ? 'historic site' : 'attraction');
  // Notable bridges only; not rail lines, expressways, flyovers or their ramps.
  if (t.bridge && t.wikidata && !/\b(line|expressway|flyover|ramp)\b/i.test(t.name ?? ''))
    return culture('bridge');
  return null;
}

function scorePoi(t) {
  let s = t.wikidata || t.wikipedia ? 3 : 0;
  if (['attraction', 'viewpoint', 'museum'].includes(t.tourism) || t.historic) s += 2;
  if (t.opening_hours) s += 1;
  return s;
}

/** Places of worship are everywhere; only the notable ones compete on equal terms. */
const notableWorship = (t) =>
  Boolean(
    t.tourism || t.historic || t.wikidata || t.wikipedia || t.wikimedia_commons || t.heritage,
  );

const STOPWORDS = new Set(['the', 'of', 's', 'ka', 'ki', 'ke', 'and']);
/** Comparison key: ASCII tokens, apostrophes and stopwords dropped, squashed, sorted (order-insensitive). */
const normName = (s) =>
  s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['\u2019`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((x) => x && !STOPWORDS.has(x))
    // Squash transliteration variants: Dashashvamedh / Dasaswamedh, Laxman / Lakshman.
    .map((x) =>
      x
        .replace(/ks/g, 'x')
        .replace(/h/g, '')
        .replace(/v/g, 'w')
        .replace(/(.)\1+/g, '$1'),
    )
    .sort()
    .join(' ');

const GENERIC = new Set(
  normName(
    'park garden gate entrance no ghat viewpoint view views point valley waterfall falls temple mandir gurudwara gurdwara mosque church cafe cafeteria restaurant market aarti children main square pit plinth sculpture statue column cemetery prayer wheel wheels tea jeep safari stunning',
  ).split(' '),
);
/** Names that say nothing ("Gurudwara", "entrance gate 1", "Manali viewpoint", "Zoo Ticket Office"). */
function genericName(name, destNames, kind) {
  if (/\b(entrance|gate (no\.? )?\d+|parking|toilets?|ticket)\b/i.test(name)) return true;
  // Signposts mapped as the place itself ("Street to Tribal museum").
  if (/^(street|road|way|path) to\b/i.test(name)) return true;
  // Park furniture and park gates mapped as their own named parks ("slide", "... vatika gate").
  if (kind === 'outdoor' && /\b(gate|slide|swing)\b/i.test(name)) return true;
  const own = new Set(destNames.flatMap((x) => normName(x).split(' ')));
  return normName(name)
    .split(' ')
    .every((x) => GENERIC.has(x) || own.has(x) || /^\d+$/.test(x));
}

const tokens = (norm) => new Set(norm.split(' '));
const subset = (a, b) => [...a].every((x) => b.has(x));

function similarNames(a, b) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (subset(ta, tb) || subset(tb, ta)) return true;
  const inter = [...ta].filter((x) => tb.has(x)).length;
  return inter / (ta.size + tb.size - inter) >= 0.5;
}

/** A specific (3+ word) name whose words all appear in the other name. */
function containedName(a, b) {
  const ta = tokens(a);
  const tb = tokens(b);
  return Math.min(ta.size, tb.size) >= 3 && (subset(ta, tb) || subset(tb, ta));
}

function curateDestination(dest, osm) {
  const mountain = MOUNTAIN_DESTINATIONS.has(dest.id);
  const [s, w, n, e] = dest.bbox;
  const bboxCentre = [round((w + e) / 2), round((s + n) / 2)];

  // Stay area: the destination's own place node (city > town > village), nearest the bbox centre.
  const rank = { city: 0, town: 1, village: 2 };
  const ownNames = new Set(placeNames(dest).map(normName));
  const placeNodes = osm.elements
    .filter((el) => {
      const t = el.tags ?? {};
      if (el.type !== 'node' || !(t.place in rank)) return false;
      return [t.name, t['name:en']].some((x) => x && ownNames.has(normName(x)));
    })
    .sort(
      (a, b) =>
        rank[a.tags.place] - rank[b.tags.place] ||
        haversine([a.lon, a.lat], bboxCentre) - haversine([b.lon, b.lat], bboxCentre),
    );
  const centre = placeNodes[0] ? [round(placeNodes[0].lon), round(placeNodes[0].lat)] : bboxCentre;

  const candidates = [];
  for (const el of osm.elements) {
    const t = el.tags ?? {};
    if (t.place && !t.tourism && !t.historic) continue;
    if (EXCLUDED_OSM.has(`${el.type}/${el.id}`)) continue;
    // Resorts, pools and stadiums tagged as attractions; rail lines tagged as historic sites.
    if (NOT_A_SIGHT_LEISURE.has(t.leisure)) continue;
    if (t.railway && !t.tourism) continue;
    const name = (t['name:en'] || t.name || '').trim();
    if (!name) continue;
    const lon = el.lon ?? el.center?.lon;
    const lat = el.lat ?? el.center?.lat;
    if (typeof lon !== 'number' || typeof lat !== 'number') continue;
    // Large areas (wildlife sanctuaries) can have their centre far outside the box.
    if (lat < s || lat > n || lon < w || lon > e) continue;
    const cls = classifyPoi(t, mountain);
    if (!cls) continue;
    const norm = normName(name);
    if (!norm || genericName(name, [dest.name, ...placeNames(dest)], cls.kind)) continue;
    const variants = new Set(
      [t.name, t['name:en'], t.alt_name, t.official_name, t.old_name]
        .filter(Boolean)
        .map(normName)
        .filter(Boolean),
    );
    candidates.push({
      poi: {
        id: `osm-${el.type}-${el.id}`,
        osm: `${el.type}/${el.id}`,
        name,
        kind: cls.kind,
        lngLat: [round(lon), round(lat)],
        tags: cls.tags,
        category: cls.category,
        wikidata: t.wikidata ?? null,
        openingHours: t.opening_hours ?? null,
      },
      score: scorePoi(t),
      fallback: (t.amenity === 'place_of_worship' && !notableWorship(t)) || neighbourhoodPark(t),
      richness: Object.keys(t).length,
      norm,
      variants,
      type: el.type,
      num: el.id,
    });
  }
  // Prominence: summed score of other notable candidates within 400 m (the tourist core).
  for (const c of candidates) {
    c.prominence = 0;
    for (const d of candidates)
      if (d !== c && !d.fallback && haversine(c.poi.lngLat, d.poi.lngLat) < 400)
        c.prominence += d.score;
  }
  // Best first; ties broken by prominence, how well-mapped the element is, then OSM id.
  const typeOrder = { relation: 0, way: 1, node: 2 };
  candidates.sort(
    (a, b) =>
      Number(a.fallback) - Number(b.fallback) ||
      b.score - a.score ||
      b.prominence - a.prominence ||
      b.richness - a.richness ||
      typeOrder[a.type] - typeOrder[b.type] ||
      a.num - b.num,
  );

  // De-duplicate: same wikidata item, same normalised name (any name variant), similar names
  // within 80 m, or a specific (3+ word) name contained in another one anywhere in the box.
  const kept = [];
  const seen = new Set();
  const seenWikidata = new Set();
  for (const c of candidates) {
    if ([...c.variants, c.norm].some((v) => seen.has(v))) continue;
    if (c.poi.wikidata && seenWikidata.has(c.poi.wikidata)) continue;
    const dup = kept.some(
      (k) =>
        (haversine(k.poi.lngLat, c.poi.lngLat) < 80 && similarNames(k.norm, c.norm)) ||
        containedName(k.norm, c.norm),
    );
    if (dup) continue;
    for (const v of [...c.variants, c.norm]) seen.add(v);
    if (c.poi.wikidata) seenWikidata.add(c.poi.wikidata);
    kept.push(c);
  }

  const isFood = (c) => c.poi.kind === 'food' || c.poi.kind === 'cafe';
  const isOpen = (c) => c.poi.kind === 'viewpoint' || c.poi.kind === 'outdoor';
  const main = kept.filter((c) => !c.fallback);
  const chosen = new Set([
    ...main.filter(isFood).slice(0, FOOD_MIN),
    ...main.filter(isOpen).slice(0, OUTDOOR_MIN),
  ]);
  const count = (pred) => [...chosen].filter(pred).length;
  const take = (pool, capped) => {
    for (const c of pool) {
      if (chosen.size >= CATALOG_LIMIT) return;
      if (chosen.has(c)) continue;
      if (isFood(c) && count(isFood) >= FOOD_MAX) continue;
      if (capped && count((x) => x.poi.category === c.poi.category) >= CATEGORY_SOFT_MAX) continue;
      chosen.add(c);
    }
  };
  take(main, true); // best-scored, with per-category soft cap
  take(main, false); // fill any remaining slots
  take(kept, false); // sparse destinations: lesser-known places of worship
  const pois = kept.filter((c) => chosen.has(c)).map((c) => c.poi);

  return {
    id: dest.id,
    name: dest.name,
    zone: 'Asia/Kolkata',
    center: centre,
    bbox: dest.bbox,
    stay: { name: `Central ${placeNames(dest)[0]} (stay area)`, lngLat: centre },
    pois,
  };
}

async function catalog() {
  console.log('OpenStreetMap - destination POI catalog (ODbL)');
  let previous = new Map();
  if (await exists(CATALOG_FILE)) {
    try {
      const old = JSON.parse(await readFile(CATALOG_FILE, 'utf8'));
      previous = new Map(old.destinations.map((d) => [d.id, d]));
    } catch {
      // Unreadable previous catalog: rebuild from scratch.
    }
  }
  const destinations = [];
  const failed = [];
  let fetched = false;
  for (const dest of CATALOG_DESTINATIONS) {
    // Be polite to the public Overpass instances: one query at a time with a pause in between.
    if (fetched) await new Promise((r) => setTimeout(r, 5000));
    fetched = false;
    try {
      const osm = await cached(`osm_poi_${dest.id}.json`, () => {
        fetched = true;
        return overpass(poiQuery(dest.bbox, placeNames(dest)), { timeoutMs: 120000 });
      });
      const entry = curateDestination(dest, osm);
      const counts = {};
      for (const p of entry.pois) counts[p.kind] = (counts[p.kind] ?? 0) + 1;
      console.log(
        `  ${dest.id}: ${entry.pois.length} POIs from ${osm.elements.length} elements ${JSON.stringify(counts)}`,
      );
      destinations.push(entry);
    } catch (err) {
      console.warn(`  ${dest.id} FAILED: ${err.message}`);
      failed.push(dest.id);
      if (previous.has(dest.id)) {
        console.warn(`  ${dest.id}: keeping entry from the previous catalog`);
        destinations.push(previous.get(dest.id));
      }
    }
  }
  const data = {
    generatedAt: new Date().toISOString().slice(0, 10) + 'T00:00:00Z',
    attribution: '© OpenStreetMap contributors, ODbL 1.0 (via Overpass API)',
    destinations,
  };
  await mkdir(dirname(CATALOG_FILE), { recursive: true });
  await writeFile(CATALOG_FILE, JSON.stringify(data, null, 1) + '\n');
  console.log(
    `wrote packages/fixtures/src/generated/catalog.json (${destinations.length} destinations)`,
  );
  if (failed.length) console.warn(`catalog: failed destinations: ${failed.join(', ')}`);
  return { failed };
}

/** `--only=catalog,routes,naturalearth` (or GEODATA_ONLY) runs a subset of the steps. */
const ONLY = new Set(
  (
    process.argv.find((a) => a.startsWith('--only='))?.slice('--only='.length) ??
    process.env.GEODATA_ONLY ??
    ''
  )
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean),
);
const runStep = (name) => ONLY.size === 0 || ONLY.has(name);

async function main() {
  if (runStep('naturalearth')) await naturalEarth();
  if (runStep('routes')) await routes();
  if (runStep('catalog')) await catalog();
}

async function routes() {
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
