# Runbook

Operating RoamTwice locally and, once the owner deploys it, on AWS
([AWS_DEPLOYMENT.md](AWS_DEPLOYMENT.md)). Commands run from the repository root unless stated.

## Local startup

```bash
pnpm install --frozen-lockfile
cp .env.example .env            # defaults work offline; no paid keys
pnpm run doctor                 # versions, .env, Windows-reserved ports, service ports
pnpm infra:up                   # Postgres+PostGIS+pgvector :25432, Redis :26379, S3 :28333
pnpm db:generate && pnpm db:migrate && pnpm db:seed
pnpm dev                        # web http://localhost:3000, API http://localhost:4000, worker
```

Owners sign in with Google. See [local OAuth setup](../README.md#google-sign-in-and-guest-invitations). Invited guests use the trip link or QR without creating an account.

Production-like local run: `pnpm build`, then `pnpm --filter @roamtwice/api start`,
`pnpm --filter @roamtwice/worker start`, `pnpm --filter @roamtwice/web start`. Container images:
see "Images" below.

### Troubleshooting

| Symptom                                                       | Cause and fix                                                                                                                                                                               |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A Compose service is "healthy" but its port refuses (Windows) | Hyper-V/WinNAT reserved the port after a reboot; Docker started the container without publishing it. `pnpm run doctor` reports it. Set the `*_PORT` variable in `.env` or restart `winnat`. |
| `address already in use` when Compose starts (CI or Linux)    | Host ports were once inside the Linux ephemeral range (32768-60999) and collided with outgoing connections. Defaults now sit below 32768 (25432, 26379, 28333, 21025, 28025).               |
| `pnpm doctor` prints pnpm's own checks                        | pnpm 12 has a built-in `doctor`; use `pnpm run doctor`.                                                                                                                                     |
| Uploads/renders fail with `SignatureDoesNotMatch`             | S3-compatible store rejects flexible checksums; keep `requestChecksumCalculation: 'WHEN_REQUIRED'` (already set).                                                                           |
| Recap stays "rendering" / stress never finishes               | The worker is not running. Locally `pnpm dev` starts it; check `docker compose logs redis`.                                                                                                 |
| Sign-up returns 429 in tests                                  | Auth endpoints are rate limited per IP; the e2e helper waits for `X-Retry-After`.                                                                                                           |
| Map is blank                                                  | WebGL unavailable: the list/2D fallback should appear; for automated browsers pass `--use-angle=swiftshader`.                                                                               |

## Images

```bash
for t in api worker web migrate; do docker buildx build --target $t --load -t roamtwice-$t:local .; done
docker buildx build --load -t roamtwice-optimizer:local services/optimizer
bash scripts/smoke-images.sh local      # Linux/CI: migrate, health, rewrite, non-root, SIGTERM
```

All images run as non-root (`node`, uid 1000; optimizer uid 10001), work with a read-only root
filesystem (writable `/tmp` and `.next/cache` only), expose health checks and stop gracefully on
SIGTERM (API drains sockets and the outbox; the worker closes queues within 20 s).

| Service   | Liveness                  | Readiness                                              |
| --------- | ------------------------- | ------------------------------------------------------ |
| api       | `GET /api/v1/health/live` | `GET /api/v1/health/ready` (Postgres, Redis, S3)       |
| worker    | `GET :4100/healthz/live`  | `GET :4100/healthz/ready` (Redis, Postgres, consumers) |
| web       | `GET /`                   | same                                                   |
| optimizer | `GET :8090/health`        | same                                                   |

## Migrations

- Authored with `pnpm db:migrate:dev` locally; committed under `packages/db/prisma/migrations`.
- Applied by the **release task** (migrate image): `bootstrap-roles` (application role and grants,
  idempotent) then `prisma migrate deploy` as the owner role. The deploy workflow runs it before
  rolling services and stops on a non-zero exit.
- Rule: migrations must be **backward compatible with the previous release** (expand → deploy →
  contract in a later release). That is what makes image rollback safe without a schema rollback.
- Prisma has no down migrations. To undo a migration in an emergency, restore (below) or write a
  forward fix migration.

## Backup

| Data                   | Mechanism                                                                             | Retention                           |
| ---------------------- | ------------------------------------------------------------------------------------- | ----------------------------------- |
| PostgreSQL (all truth) | RDS automated backups + point-in-time recovery; final snapshot on delete              | 7 days (`db_backup_retention_days`) |
| Private objects        | S3 versioning; deleted uploads recoverable for 7 days                                 | renders expire after 30 days        |
| Redis/Valkey           | Not backed up for correctness (queues and presence are re-creatable)                  | 1 daily snapshot                    |
| `APP_ENCRYPTION_KEY`   | **Owner must store a copy offline.** Without it, private budgets cannot be decrypted. | -                                   |

**Rehearsal (local, verified 2026-12-15):** `pnpm rehearse:restore` dumps the Compose database with
`pg_dump -Fc`, restores it into a scratch database, compares row counts of all 32 tables and the
migration list, then drops the scratch copy. Last run: 456 rows, 2 migrations, 469 KB dump, 4.5 s,
`restore verified`.

**Restore on AWS (owner):**

```bash
# Point-in-time restore to a NEW instance (the original stays untouched)
aws rds restore-db-instance-to-point-in-time \
  --source-db-instance-identifier roamtwice-production \
  --target-db-instance-identifier roamtwice-production-restore \
  --restore-time 2027-01-01T10:00:00Z \
  --db-subnet-group-name roamtwice-production --vpc-security-group-ids <db-sg> \
  --db-parameter-group-name roamtwice-production-pg17 --no-publicly-accessible
aws rds wait db-instance-available --db-instance-identifier roamtwice-production-restore
# Verify (row counts, latest revision timestamps) from a one-off task, then either
#  a) point DATABASE_URL/MIGRATION_DATABASE_URL in the secret at the new endpoint and redeploy, or
#  b) copy the needed rows back.
# Rename/swap instances only after verification; keep the old instance until the incident closes.
```

## Rollback

| Change         | How                                                                                                                                                                                                  |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bad deploy     | Automatic: the ECS deployment circuit breaker rolls back if new tasks fail health checks. Manual: run the deploy workflow with the previous green SHA (images are immutable and kept for 30 builds). |
| Bad migration  | Forward-fix migration; if data was damaged, point-in-time restore to a new instance (above).                                                                                                         |
| Infrastructure | `git revert` the Terraform change, `terraform plan`, review, `terraform apply`. Deletion protection on RDS and the ALB blocks accidental destroys.                                                   |

## Incident response

1. **Acknowledge** the alarm email; note start time.
2. **Triage** with the alarm that fired:
   - _No healthy api/web targets_: `aws ecs describe-services --cluster <c> --services api web`
     (events show failing health checks or image pull errors); check `/roamtwice/<env>/api` logs.
   - _ALB 5xx / p95 latency_: API logs filtered by `"level":50`; RDS Performance Insights for slow
     queries; Valkey memory.
   - _Worker not running_: worker logs; Redis reachability; a render job crash loop shows as
     repeated `job failed` lines. Jobs are retried and stale renders can be re-requested by users.
   - _DB storage_: storage autoscaling raises to 5× allocated; investigate growth (`audit_event`,
     `outbox_event`, `revision`).
   - _Cache memory_: with `noeviction`, BullMQ writes fail when full. Purge completed jobs
     (`ops` queue runs hourly purges) or scale the node.
3. **Mitigate**: roll back (above), scale (`aws ecs update-service --desired-count`), or put the
   app in read-only mode by scaling the worker to 0 (planning remains usable; renders and stress
   pause).
4. **Privacy incident** (possible exposure of private inputs): revoke sessions
   (`DELETE FROM session` forces sign-in), rotate `BETTER_AUTH_SECRET`; if `APP_ENCRYPTION_KEY` is
   suspected, re-encrypt private inputs with a new key before rotating (no automated tool yet).
5. **Record** a timeline, cause, fix and follow-up in the repository's issue tracker.

## Data retention and user requests

- Export: Settings → "Export my data" (`GET /api/v1/me/export`).
- Deletion: Settings → "Delete account" removes credentials, sessions, private inputs, consents
  and profile, anonymises the user row, deletes trips where the user was the only member and hands
  other owned trips to an organizer (or the next member). Shared plan history stays, attributed to
  "Deleted traveler".
- Offline copies on devices expire after 30 days and are purged on sign-out or lost access.
- Location grants expire (≤ 2 hours by default) and can be stopped at any time.

## Teardown

See [AWS_DEPLOYMENT.md → Shutdown and teardown](AWS_DEPLOYMENT.md#shutdown-and-teardown). Locally:
`pnpm infra:down` (keeps volumes) or `docker compose down -v` (deletes local data).
