# Research and feasibility

Dates are when the observation was made. **Observation** = checked by us on that date.
**Hypothesis** = believed from prior knowledge, not re-verified; treat as unconfirmed.

## 1. Comparable products (positioning)

| Product              | What it does well                              | Gap RoamTwice targets                                       | Basis      |
| -------------------- | ---------------------------------------------- | ----------------------------------------------------------- | ---------- |
| Wanderlog            | Collaborative itineraries, map + list, budgets | No simulation of timing/cost consequences, no repair search | Hypothesis |
| TripIt               | Imports confirmations into a timeline          | Single-traveler, no what-if, no group cost split            | Hypothesis |
| Google Maps / Travel | Routing, places, saved lists                   | No multi-origin meeting optimization or plan feasibility    | Hypothesis |
| Rome2Rio             | Door-to-door mode comparison                   | No itinerary, no group, no stress testing                   | Hypothesis |
| Splitwise            | Expense splitting and settlement               | Disconnected from the plan and its commitments              | Hypothesis |
| Figma / Google Docs  | Real-time presence and conflict-free editing   | Not travel-aware; RoamTwice reuses the interaction model    | Hypothesis |

Differentiator: a deterministic engine that plays the trip over time for every traveler, with
explainable repairs and seeded stress tests, bound to revisions and privacy rules.

## 2. Feasibility experiments

| #   | Question                                                               | Result (2026-12-14/15)                                                                                                                                                                                                              | Decision                                                                                                                                         |
| --- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| E1  | Can MapLibre render a real globe with atmosphere from local data only? | **Observation:** MapLibre GL JS 6.22 `projection: globe` + `sky` atmosphere renders Natural Earth GeoJSON with self-hosted Noto glyphs. Headless Chromium (SwiftShader) renders it.                                                 | Use for landing globe and trip map; no tile key needed.                                                                                          |
| E2  | Does the bundled MapLibre worker load under Next.js 16 / Turbopack?    | **Observation:** "Worker failed to load" because the worker is resolved relative to the renamed chunk. Fixed by copying `maplibre-gl-worker.mjs` to `/public/maplibre` and calling `setWorkerUrl`.                                  | `apps/web/scripts/copy-maplibre-worker.mjs` runs before dev/build.                                                                               |
| E3  | Is the map container sized correctly?                                  | **Observation:** `.maplibregl-map { position: relative }` overrides Tailwind `absolute`, giving a 300 px canvas.                                                                                                                    | Map element is `h-full w-full` inside an absolutely positioned wrapper.                                                                          |
| E4  | Can we get street-level geometry with redistribution rights?           | **Observation:** Overpass (kumi.systems, private.coffee mirrors) returned the Jaipur road network: 78,768 car nodes; 14 sample routes computed by Dijkstra; 811 KiB of core buildings. overpass-api.de returned 406/502 under load. | Reproducible `pnpm geodata` with caching, mirror rotation and non-fatal optional layers. ODbL attribution in UI and `public/geo/ATTRIBUTION.md`. |
| E5  | Rail geometry Delhi→Jaipur?                                            | **Observation:** Overpass rail query timed out twice.                                                                                                                                                                               | Leg is a labelled schematic corridor through real stations; UI marks it approximate. Retry later.                                                |
| E6  | 3D vehicles aligned to routes?                                         | **Observation:** fill-extrusion boxes rotated by route bearing render with depth against extruded buildings; heading derived from polyline segment. Three.js not required for current needs.                                        | Keep Three.js/R3F out of the bundle until a measured need (documented departure).                                                                |
| E7  | Terrain?                                                               | **Observation:** AWS Terrain Tiles (Terrarium PNG, public, no key) load as `raster-dem`; MapLibre warns when hillshade and terrain share a source — fixed with two sources.                                                         | Terrain on by default, off in low-power mode. Online only.                                                                                       |
| E8  | Local S3 store?                                                        | **Observation:** `minio/minio` image pulls now fail ("pull access denied"); quay.io returned 401. SeaweedFS 3.85 (Apache-2.0) works with path-style S3.                                                                             | Use SeaweedFS locally; S3 in AWS.                                                                                                                |
| E9  | PostGIS + pgvector image?                                              | **Observation:** `postgis/postgis:17-3.5` uses Debian bullseye; PGDG bullseye repo 404s. `pgvector/pgvector:0.8.1-pg17-bookworm` + `postgresql-17-postgis-3` gives PG 17.12, PostGIS 3.7.0, pgvector 0.8.1.                         | `infra/postgres/Dockerfile`.                                                                                                                     |
| E10 | Background jobs throughput                                             | **Observation:** 1,000-run Jaipur stress job via BullMQ worker completed in 1.7 s (dev laptop, repair off).                                                                                                                         | Meets the 30 s target with margin; repair-on runs to be measured.                                                                                |
| E11 | Solver                                                                 | **Observation:** OR-Tools CP-SAT (Python 3.13) solves all 36 Jaipur states identically to an exhaustive oracle in < 10 ms each.                                                                                                     | Optional service; TypeScript exhaustive search stays the default for ≤ 12 levers.                                                                |
| E12 | Offline                                                                | Hypothesis to verify in stage 15: service worker + IndexedDB pack opens offline in Chromium and WebKit.                                                                                                                             | Pending.                                                                                                                                         |
| E13 | Video export                                                           | Hypothesis: Remotion's license requires a company license for organisations above a size threshold; a canvas-frame + ffmpeg pipeline avoids that dependency.                                                                        | Decide in stage 16 after checking current terms.                                                                                                 |

## 3. Data coverage

- Global: Natural Earth land, lakes, rivers, populated places (public domain). International boundaries deliberately omitted.
- Street level: Jaipur only (OSM extract). Rishikesh sample uses place points and straight-line legs labelled approximate.
- Schedules, fares and hours: synthetic sample values, labelled `simulated`/`estimated`. No live transport provider is integrated; travelers can enter quotes.

## 4. Open questions

- Which authorized rail schedule/fare source is usable for India (IRCTC partner APIs require agreements) — owner decision.
- Commercial weather source once the product is commercial (Open-Meteo free tier is non-commercial only).
