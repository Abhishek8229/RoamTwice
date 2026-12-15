/**
 * Creates (or updates) the least-privilege application role on a managed database such as RDS,
 * where infra/postgres/init.sql does not run. Idempotent; safe to re-run before or after migrations.
 *
 *   MIGRATION_DATABASE_URL=postgresql://owner:...@host/roamtwice \
 *   DATABASE_URL=postgresql://roamtwice_app:<password>@host/roamtwice \
 *   pnpm --filter @roamtwice/db bootstrap:roles
 *
 * The role name and password are taken from DATABASE_URL, so the secret that the API and worker
 * read is the only place the application password exists. Nothing is printed except role names.
 */
import { config } from 'dotenv';
import { resolve } from 'node:path';
import pg from 'pg';

config({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
if (!ownerUrl || !appUrl) {
  console.error('MIGRATION_DATABASE_URL and DATABASE_URL are required');
  process.exit(1);
}
const app = new URL(appUrl);
const role = decodeURIComponent(app.username);
const password = decodeURIComponent(app.password);
const owner = decodeURIComponent(new URL(ownerUrl).username);
if (!/^[a-z_][a-z0-9_]{2,62}$/.test(role)) throw new Error('Unexpected application role name');
if (role === owner) throw new Error('DATABASE_URL must use a role other than the owner');
if (password.length < 16)
  throw new Error('Application role password must be at least 16 characters');

const client = new pg.Client({ connectionString: ownerUrl });
await client.connect();
try {
  await client.query('BEGIN');
  const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
  // format() quotes the identifier and literal server-side; nothing is concatenated in JS.
  const stmt = await client.query<{ sql: string }>(
    exists.rowCount
      ? 'SELECT format($$ALTER ROLE %I WITH LOGIN PASSWORD %L$$, $1::text, $2::text) AS sql'
      : 'SELECT format($$CREATE ROLE %I WITH LOGIN PASSWORD %L$$, $1::text, $2::text) AS sql',
    [role, password],
  );
  await client.query(stmt.rows[0]!.sql);
  const db = (await client.query<{ db: string }>('SELECT current_database() AS db')).rows[0]!.db;
  const grants = await client.query<{ sql: string }>(
    `SELECT unnest(ARRAY[
       format('GRANT CONNECT ON DATABASE %I TO %I', $1::text, $2::text),
       format('GRANT USAGE ON SCHEMA public TO %I', $2::text),
       format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO %I', $2::text),
       format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO %I', $2::text),
       format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', $3::text, $2::text),
       format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO %I', $3::text, $2::text)
     ]) AS sql`,
    [db, role, owner],
  );
  for (const g of grants.rows) await client.query(g.sql);
  await client.query('COMMIT');
  console.log(`role ${role}: ${exists.rowCount ? 'updated' : 'created'}; grants applied in ${db}`);
} catch (err) {
  await client.query('ROLLBACK').catch(() => undefined);
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await client.end();
}
