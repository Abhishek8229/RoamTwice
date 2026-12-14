import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import { config } from 'dotenv';
import pg from 'pg';
import { createDb, type Db } from '../../src/index';

config({ path: resolve(import.meta.dirname, '../../../../.env'), quiet: true });
const url = process.env.TEST_DATABASE_URL!;
let db: Db;

const uid = () => crypto.randomUUID();

async function makeTrip() {
  const userId = uid();
  await db.user.create({
    data: { id: userId, name: 'T', email: `${userId}@example.test`, emailVerified: true },
  });
  const trip = await db.trip.create({ data: { ownerId: userId, title: 'Constraint test' } });
  return { userId, tripId: trip.id };
}

beforeAll(() => {
  db = createDb({ url, max: 3 });
});
afterAll(async () => {
  await db?.$disconnect();
});

describe('migrations and extensions', () => {
  it('has PostGIS, pgvector and pgcrypto enabled', async () => {
    const rows = await db.$queryRaw<
      { extname: string }[]
    >`SELECT extname FROM pg_extension ORDER BY extname`;
    expect(rows.map((r) => r.extname)).toEqual(
      expect.arrayContaining(['pgcrypto', 'postgis', 'vector']),
    );
  });

  it('records every migration as applied and the schema matches Prisma (no drift)', async () => {
    const applied = await db.$queryRaw<
      { n: bigint }[]
    >`SELECT count(*)::bigint AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    expect(Number(applied[0]!.n)).toBeGreaterThanOrEqual(2);
    // `migrate diff` exits 2 when the database differs from the schema.
    const out = execSync(
      'pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code',
      {
        cwd: resolve(import.meta.dirname, '../..'),
        env: { ...process.env, MIGRATION_DATABASE_URL: url },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    expect(out).toMatch(/No difference|empty migration/i);
  });
});

describe('constraints that protect correctness', () => {
  it('rejects a duplicate offline expense client ID within a trip but allows it in another trip', async () => {
    const a = await makeTrip();
    const b = await makeTrip();
    const row = {
      clientId: 'exp-dup-1',
      kind: 'payment',
      currency: 'INR',
      amountMinor: 1000n,
      payerId: 't1',
      occurredAt: new Date(),
      createdBy: a.userId,
    };
    await db.expenseEntry.create({ data: { ...row, tripId: a.tripId } });
    await expect(db.expenseEntry.create({ data: { ...row, tripId: a.tripId } })).rejects.toThrow();
    await expect(
      db.expenseEntry.create({ data: { ...row, tripId: b.tripId } }),
    ).resolves.toBeTruthy();
  });

  it('enforces one membership per user and per traveler ID in a trip', async () => {
    const t = await makeTrip();
    await db.tripMember.create({
      data: { tripId: t.tripId, userId: t.userId, role: 'owner', travelerId: 'tr-1' },
    });
    await expect(
      db.tripMember.create({
        data: { tripId: t.tripId, userId: t.userId, role: 'editor', travelerId: 'tr-2' },
      }),
    ).rejects.toThrow();
    const other = uid();
    await db.user.create({ data: { id: other, name: 'O', email: `${other}@example.test` } });
    await expect(
      db.tripMember.create({
        data: { tripId: t.tripId, userId: other, role: 'editor', travelerId: 'tr-1' },
      }),
    ).rejects.toThrow();
  });

  it('keeps revision numbers unique per branch and outbox sequences unique per trip', async () => {
    const t = await makeTrip();
    const br = await db.branch.create({
      data: { tripId: t.tripId, name: 'Main', createdById: t.userId },
    });
    const rev = {
      tripId: t.tripId,
      branchId: br.id,
      number: 1,
      parentIds: [],
      authorId: t.userId,
      document: {},
      engineVersion: 'x',
      docHash: 'h',
    };
    await db.revision.create({ data: rev });
    await expect(db.revision.create({ data: rev })).rejects.toThrow();
    await db.outboxEvent.create({
      data: { tripId: t.tripId, seq: 1, name: 'revision.committed', payload: {} },
    });
    await expect(
      db.outboxEvent.create({ data: { tripId: t.tripId, seq: 1, name: 'x', payload: {} } }),
    ).rejects.toThrow();
  });

  it('cascades trip deletion to dependent rows (no orphans)', async () => {
    const t = await makeTrip();
    await db.invite.create({
      data: {
        tripId: t.tripId,
        tokenHash: `h-${uid()}`,
        role: 'viewer',
        expiresAt: new Date(Date.now() + 1e6),
        createdById: t.userId,
      },
    });
    await db.trip.delete({ where: { id: t.tripId } });
    expect(await db.invite.count({ where: { tripId: t.tripId } })).toBe(0);
  });
});

describe('spatial catalogue (PostGIS)', () => {
  it('runs the seed twice without duplicating rows and answers metre-based radius queries', async () => {
    const env = { ...process.env, MIGRATION_DATABASE_URL: url, DATABASE_URL: url };
    const cwd = resolve(import.meta.dirname, '../..');
    execSync('pnpm exec tsx prisma/seed.ts', { cwd, env, stdio: 'pipe' });
    const first = await db.$queryRaw<
      { n: bigint }[]
    >`SELECT count(*)::bigint AS n FROM place_catalog`;
    execSync('pnpm exec tsx prisma/seed.ts', { cwd, env, stdio: 'pipe' });
    const second = await db.$queryRaw<
      { n: bigint }[]
    >`SELECT count(*)::bigint AS n FROM place_catalog`;
    expect(second[0]!.n).toBe(first[0]!.n);
    // Hawa Mahal → Jaipur Junction is ~3.9 km: inside 5 km, outside 3 km.
    const within = async (m: number) =>
      (
        await db.$queryRaw<
          { id: string }[]
        >`SELECT id FROM place_catalog WHERE ST_DWithin(geog, ST_SetSRID(ST_MakePoint(75.8267, 26.9239), 4326)::geography, ${m})`
      ).map((r) => r.id);
    expect(await within(5000)).toContain('place:jaipur-junction');
    expect(await within(3000)).not.toContain('place:jaipur-junction');
    const plan = await db.$queryRaw<
      { 'QUERY PLAN': string }[]
    >`EXPLAIN SELECT id FROM place_catalog WHERE ST_DWithin(geog, ST_SetSRID(ST_MakePoint(75.8, 26.9), 4326)::geography, 1000)`;
    expect(plan.length).toBeGreaterThan(0);
  });
});

describe('least privilege', () => {
  it('the application role can read and write rows but cannot change the schema', async () => {
    // Roles exist cluster-wide (created by infra/postgres/init.sql); grant DML on the test DB for this check.
    await db.$executeRawUnsafe('GRANT CONNECT ON DATABASE roamtwice_test TO roamtwice_app');
    await db.$executeRawUnsafe('GRANT USAGE ON SCHEMA public TO roamtwice_app');
    await db.$executeRawUnsafe(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO roamtwice_app',
    );
    const appUrl = new URL(url);
    appUrl.username = 'roamtwice_app';
    appUrl.password = 'roamtwice_app_local';
    const client = new pg.Client({ connectionString: appUrl.toString() });
    await client.connect();
    try {
      await expect(client.query('SELECT count(*) FROM trip')).resolves.toBeTruthy();
      await expect(client.query('CREATE TABLE should_fail (id int)')).rejects.toThrow(
        /permission denied/,
      );
      await expect(client.query('DROP TABLE trip')).rejects.toThrow(
        /must be owner|permission denied/,
      );
    } finally {
      await client.end();
    }
  });
});
