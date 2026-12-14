# Map data in this folder

| File | Source | License |
| --- | --- | --- |
| `land.geojson`, `lakes.geojson`, `rivers.geojson`, `cities.geojson` | [Natural Earth](https://www.naturalearthdata.com/) v5.1.2 (50 m physical, 10 m populated places), coordinates rounded to 3 decimals | Public domain |
| `jaipur-roads.geojson`, `jaipur-buildings.geojson`, `jaipur-areas.geojson` | © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), extracted via the Overpass API | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) |

The OpenStreetMap-derived files are a Derivative Database under the ODbL. They are made available
under the same license. Regenerate them with `pnpm geodata` (see `scripts/geodata/build.mjs`, which
documents every filter and simplification step). Building heights marked `est: true` were not present
in OSM and use a deterministic placeholder height; the app labels 3D buildings as approximate.

International boundary lines are intentionally not included.
