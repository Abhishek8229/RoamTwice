# Database

Schema: `packages/db/prisma/schema.prisma`. Migrations: `packages/db/prisma/migrations` (first migration enables `postgis`, `vector`, `pgcrypto`).

## Entity relationships

```mermaid
erDiagram
  user ||--o{ session : has
  user ||--o{ account : has
  user ||--o| traveler_profile : has
  user ||--o{ consent : grants
  user ||--o{ trip_member : joins
  trip ||--o{ trip_member : has
  trip ||--o{ invite : issues
  trip ||--o{ private_input : "per member (encrypted)"
  trip ||--o{ branch : has
  branch ||--o{ revision : "immutable chain"
  trip ||--o{ outbox_event : emits
  trip ||--o{ comment : has
  trip ||--o{ vote : has
  trip ||--o{ approval : "bound to revision"
  trip ||--o{ expense_entry : records
  trip ||--o{ actual_event : records
  trip ||--o{ location_grant : "time-limited"
  trip ||--o{ checklist_item : has
  trip ||--o{ stress_run : runs
  trip ||--o{ publication : publishes
  publication ||--o{ bookmark : has
  publication ||--o{ report : has
  trip ||--o{ upload : stores
  trip ||--o{ recap : has
```

Text form: a **trip** has members (unique per user and per traveler ID), invites (token hash unique), one private-input row per member,
branches whose head points to exactly one revision; revisions store the full shared document (`jsonb`), parent IDs (two for merges),
author, change set and hash. Operational tables: idempotency records, audit events, job records, guest drafts, place catalogue (PostGIS).

## Keys and constraints

| Table                                             | Key constraints                                                       |
| ------------------------------------------------- | --------------------------------------------------------------------- |
| `trip_member`                                     | `UNIQUE(tripId, userId)`, `UNIQUE(tripId, travelerId)`                |
| `invite`                                          | `UNIQUE(tokenHash)`; `uses ≤ maxUses` checked under row lock          |
| `revision`                                        | `UNIQUE(branchId, number)`                                            |
| `outbox_event`                                    | `UNIQUE(tripId, seq)`; `trip.seq` incremented in the same transaction |
| `expense_entry`, `actual_event`, `checklist_item` | `UNIQUE(tripId, clientId)` — offline replay safety                    |
| `idempotency_record`                              | `UNIQUE(userKey, key)`                                                |
| `vote`                                            | `UNIQUE(tripId, subjectType, subjectId, userId)`                      |
| `place_catalog`                                   | GiST index on `geog geography(Point,4326)`                            |

Cross-trip references are prevented by scoping every lookup with `tripId` (e.g. `revision.findFirst({ id, tripId })`) and by foreign keys.

## Private data separation

- Budgets, free-text origins and notes in `private_input` are AES-256-GCM encrypted with `APP_ENCRYPTION_KEY` (`apps/api/src/lib/crypto.ts`); only the owner can read them back; the engine decrypts in memory for authorised computation.
- Shared plan documents never include private inputs. Home places are flagged `private` and rounded to ~10 km for other viewers.
- Invitation and guest-draft tokens are stored as SHA-256 hashes only.
- Publications store a sanitised snapshot (`sanitizeForPublic`).

## Spatial

Coordinates are `[lng, lat]` (EPSG:4326). Distances use `geography` (metres): `ST_DWithin(geog, point, 10000)` is checked by the seed.

## Retention and deletion

| Data                | Policy                                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guest drafts        | 7 days, purged hourly by the worker                                                                                                                                       |
| Idempotency records | 7 days                                                                                                                                                                    |
| Stress summaries    | 14 days (`expiresAt`), then summary cleared                                                                                                                               |
| Location positions  | cleared when a grant expires or is stopped                                                                                                                                |
| Account deletion    | sessions, accounts, profile, consents, private inputs, grants deleted; user row anonymised; sole-member trips soft-deleted; shared trips transferred to another organiser |
| Trip deletion       | soft delete + private inputs and grants deleted + publications removed                                                                                                    |

## Migration, backup, restore

- Fresh install: `pnpm db:migrate` (owner role) then `pnpm db:seed` (idempotent upserts).
- Forward-only migrations; recovery is a documented forward fix. Test DB (`roamtwice_test`) is migrated from empty by the integration suite on every run.
- Backup/restore rehearsal: `docs/RUNBOOK.md` (pg_dump custom format → restore into a scratch database → row-count check).
- Roles: `roamtwice` (owner/migrations), `roamtwice_app` and `roamtwice_worker` (DML only) — `infra/postgres/init.sql`.
