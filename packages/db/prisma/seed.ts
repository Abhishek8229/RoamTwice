/**
 * Repeatable seed: the licensed place catalogue (PostGIS) for discovery. Running it twice
 * leaves the same rows. Demo users are created through the normal sign-up flow, never here,
 * so no credentials live in the repository.
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import { createDb } from '../src/index';
import { GROUP_CANDIDATES, JAIPUR_PLAN, MOUNTAIN_PLAN } from '@roamtwice/fixtures';

config({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const db = createDb({ url, max: 2, applicationName: 'roamtwice-seed' });

const rows = [
  ...[...JAIPUR_PLAN.places, ...MOUNTAIN_PLAN.places]
    .filter((p) => !p.private)
    .map((p) => ({
      id: `place:${p.id}`,
      name: p.name,
      kind: p.kind,
      region: p.lngLat[1] > 29 ? 'Uttarakhand' : 'Rajasthan',
      zone: p.zone,
      tags: [p.kind],
      lng: p.lngLat[0],
      lat: p.lngLat[1],
      provenance: p.provenance,
    })),
  ...GROUP_CANDIDATES.map((c) => ({
    id: `dest:${c.id}`,
    name: c.name,
    kind: 'destination',
    region: c.region,
    zone: c.zone,
    tags: [...c.tags],
    lng: c.lngLat[0],
    lat: c.lngLat[1],
    provenance: c.provenance,
  })),
];

for (const r of rows) {
  await db.$executeRaw`
    INSERT INTO place_catalog (id, name, kind, region, zone, tags, geog, provenance)
    VALUES (${r.id}, ${r.name}, ${r.kind}, ${r.region}, ${r.zone}, ${r.tags}, ST_SetSRID(ST_MakePoint(${r.lng}, ${r.lat}), 4326)::geography, ${JSON.stringify(r.provenance)}::jsonb)
    ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, kind = EXCLUDED.kind, region = EXCLUDED.region, tags = EXCLUDED.tags, geog = EXCLUDED.geog, provenance = EXCLUDED.provenance`;
}
const count = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*)::bigint AS n FROM place_catalog`;
// Spatial sanity check: places within 10 km of Hawa Mahal (meter-aware geography distance).
const near = await db.$queryRaw<
  { n: bigint }[]
>`SELECT count(*)::bigint AS n FROM place_catalog WHERE ST_DWithin(geog, ST_SetSRID(ST_MakePoint(75.8267, 26.9239), 4326)::geography, 10000)`;
console.info(
  `seeded place_catalog: ${count[0]!.n} rows (${near[0]!.n} within 10 km of Hawa Mahal)`,
);
await db.$disconnect();
