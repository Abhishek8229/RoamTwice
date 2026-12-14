# High-level design

## System context

```
 Browser (Next.js app, PWA, MapLibre, deterministic engine for guest sandbox)
    │  same origin: https://app/…   (/api/* rewritten to the API; /ws to the API)
    ▼
 Web (Next.js server) ──► API (Fastify, Better Auth, WebSocket hub) ──► PostgreSQL + PostGIS + pgvector
                                │        ▲                                   ▲
                                │        │ Redis pub/sub (fan-out, rate limits, previews)   │
                                ▼        │                                   │
                             BullMQ ──► Worker (stress, purge, render) ──────┘
                                │
                                └──► Optimizer (Python CP-SAT, optional, numeric inputs only)
 Object storage (S3 / SeaweedFS): private uploads and renders via short-lived signed URLs
 Mail (SMTP / Mailpit)          External, optional: OpenFreeMap tiles, AWS terrain tiles, Open-Meteo, AI provider
```

## Boundaries and ownership

| Component             | Owns                                                                                                                           | Never does                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `packages/domain`     | Money, time, intervals, schedule engine, feasibility rules, repair search, ranking, merge, commands, intake parser             | I/O, clock, randomness                                 |
| `packages/simulation` | Playback index (`sceneAt`), seeded stress runner                                                                               | I/O                                                    |
| `apps/api`            | Identity, sessions, authorization, revisions, idempotency, outbox, private-input encryption, redaction, job admission, sockets | Trust client-chosen identity or room IDs               |
| `apps/worker`         | Long stress runs, retention purge, (stage 16) renders                                                                          | Serve user traffic                                     |
| `services/optimizer`  | Bounded 0/1 repair selection                                                                                                   | See names, places, budgets in clear text, or free text |
| `apps/web`            | Presentation, map, sandbox, offline client                                                                                     | Decide truth for saved trips (server re-evaluates)     |

## Trust boundaries

1. Browser → API: every request authenticated by session cookie; trip-scoped routes call `requireMember(trip, user, minRole)`; non-members get 404.
2. API → database: least-privilege role `roamtwice_app` (DML only); migrations run as owner role.
3. API → optimizer: numeric problem only; result revalidated by the TS engine before any use.
4. API → AI provider (optional): minimal redacted prompt; output parsed by schema and downgraded to `estimated`.
5. Public pages: snapshot built by `sanitizeForPublic` (no budgets, homes, bookings, names, comments).

## Data flow for a plan change

Client command `{baseRevision, requestId, commands}` → schema validation → role check → idempotency reservation →
transaction: lock branch row, compare head, apply pure commands, validate document, insert revision, move head,
invalidate approvals, insert outbox event → commit → dispatcher publishes to Redis `trip:<id>` → hubs fan out to
authorised sockets → clients refetch. Redis loss only delays fan-out; the outbox and `seq` let clients catch up.

## Failure behaviour

| Failure                        | Behaviour                                                                                                               |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Redis down                     | API readiness degraded; writes still commit; outbox drains when Redis returns; rate limiting fails open (`skipOnError`) |
| Worker crash                   | BullMQ re-delivers (3 attempts, exponential backoff); run record shows `queued`/`failed` with error                     |
| Optimizer down                 | Repair search uses the TypeScript exhaustive / size-ordered search                                                      |
| Provider (tiles, terrain) down | Local style remains; terrain disabled; map labels show attribution of what loaded                                       |
| Stale client                   | 409 `stale_revision` with head revision; never silently overwrites                                                      |
| Socket gap                     | `sinceSeq` replay ≤ 500 events, else `resync.required`                                                                  |

## Proposed AWS topology (see AWS_DEPLOYMENT.md)

Single region (ap-south-1, Mumbai): CloudFront → ALB (HTTPS + WebSockets) → ECS Fargate services (web, api, worker, optimizer)
in private subnets; RDS for PostgreSQL 17 (PostGIS, pgvector) Multi-AZ optional; ElastiCache for Redis (Valkey-compatible);
S3 private bucket with lifecycle rules; SES for mail; Secrets Manager; CloudWatch logs/metrics; GitHub OIDC deploy role.
