# High-level design

## System context

```
 Browser (Next.js app, PWA, MapLibre, deterministic engine for the guest sandbox)
    │  /api/* goes to the web origin and Next.js rewrites it to the API.
    │  WebSocket: ws://<host>:4000/ws when the page is on :3000 (local), otherwise same-origin /ws
    │  (the load balancer must route /ws to the API), or NEXT_PUBLIC_WS_URL if set.
    ▼
 Web (Next.js server) ──► API (Fastify, Better Auth, WebSocket hub) ──► PostgreSQL + PostGIS + pgvector
                          │  │  │
                          │  │  └──► Redis (pub/sub fan-out, rate limits, repair previews, AI quota, weather cache)
                          │  └──► BullMQ queues ──► Worker (stress, hourly purge, recap render)
                          │                           └──► PostgreSQL, Redis, object storage
                          └──► Optimizer (Python CP-SAT, optional, numeric inputs only)
 Object storage (S3 API; SeaweedFS locally): private uploads and renders via short-lived signed URLs
 Google OAuth (owner identity)
 External, optional: OpenFreeMap tiles, AWS terrain tiles, Open-Meteo (WEATHER_MODE=live), AI provider,
                     any public web page a traveler imports by link
```

## Boundaries and ownership

| Component             | Owns                                                                                                                                                                                                                     | Never does                                             |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| `packages/domain`     | Money, time, intervals, schedule engine, feasibility rules, repair search, ranking, merge, commands, intake parser, itinerary generation, conversational edits, decision rules, replan from actuals, preference learning | I/O, clock, randomness                                 |
| `packages/simulation` | Playback index (`sceneAt`), seeded stress runner                                                                                                                                                                         | I/O                                                    |
| `packages/story`      | Recap (Travel Wrapped) story and deterministic frame drawing                                                                                                                                                             | I/O                                                    |
| `packages/fixtures`   | Sample plans (Jaipur, group trip, mountain), sample journey corridors, the OpenStreetMap place catalogue (`src/generated/catalog.json`, 8 destinations)                                                                  | Live provider calls                                    |
| `apps/api`            | Identity, sessions, authorization, revisions, idempotency, outbox, private-input encryption, redaction, job admission, sockets, booking imports, weather, optional AI intake                                             | Trust client-chosen identity or room IDs               |
| `apps/worker`         | Stress runs, hourly retention purge, recap video renders                                                                                                                                                                 | Serve user traffic                                     |
| `services/optimizer`  | Bounded 0/1 repair selection                                                                                                                                                                                             | See names, places, budgets in clear text, or free text |
| `apps/web`            | Presentation, map, sandbox, offline client                                                                                                                                                                               | Decide truth for saved trips (server re-evaluates)     |

## Where plan content comes from

- **Itinerary generation** is deterministic and model-free (`packages/domain/src/generate.ts`). It builds four
  alternatives from the OpenStreetMap place catalogue in `packages/fixtures/src/generated/catalog.json` (8 destinations,
  built offline by `pnpm geodata`). Every alternative is evaluated by the engine before it is offered.
- **Travel times** between stops are labelled estimates from straight-line distance × 1.4 (walking at 4.5 km/h, road at
  20 km/h plus 10 min). OSRM road routing is **not built** and
  `docker-compose.yml` has no `routing` service. The Jaipur sample uses precomputed OpenStreetMap shortest paths for city
  legs and labelled schematic corridors between cities (`packages/fixtures/src/geo/jaipurRoutes.ts`).
- **Fares** come from the labelled sample corridors (Delhi, Lucknow and Jaipur origins, `apps/api/src/routes/discover.ts`)
  or from quotes users enter. Generated plans never invent prices; missing prices stay unknown.
- **Weather** comes from `apps/api/src/services/weather.ts`: `fixture` (deterministic, labelled simulated), `live`
  (Open-Meteo forecast, no key, 16-day horizon, Redis cache for 3 hours) or `disabled`.
- **Booking imports** (`apps/api/src/routes/media.ts`): pasted text; PDFs read with `unpdf` in a worker thread with
  memory and time limits (`apps/api/src/lib/pdf-text.ts`, `apps/api/src/workers/pdf-text.worker.ts`); links fetched
  through `apps/api/src/lib/safe-fetch.ts`. Social networks that do not allow third-party reading (Instagram, Facebook,
  TikTok, X, Threads, LinkedIn, Pinterest, Snapchat) are not contacted; the traveler pastes the text instead. Photos
  are stored but not read (no OCR). Every extracted field needs the traveler's confirmation.
- **AI intake** is optional (`apps/api/src/services/ai.ts`, Vercel AI SDK with OpenAI or Anthropic). It runs only when
  `AI_PROVIDER`, `AI_MODEL` and the matching key are set; otherwise the deterministic parser is used alone.

## Trust boundaries

1. Browser → API: every request authenticated by session cookie; trip-scoped routes call `requireMember(db, tripId, userId, minRole)`; non-members get 404.
2. API → database: least-privilege role `roamtwice_app` (DML only); migrations run as owner role.
3. API → optimizer: numeric problem only (opaque lever effects); result revalidated by the TS engine before any use.
4. API → AI provider (optional): the traveler's request text (up to 2,000 characters) is sent; it is not logged. The
   output schema has no money, fare or date fields. Only values whose quoted span appears in the request are kept, as
   low-confidence assumptions the traveler confirms. Calls are capped per user per day.
5. API → imported links: `safeFetch` allows http(s) on ports 80/443 only, refuses credentials in URLs, resolves DNS
   inside the socket and refuses private, loopback, link-local and reserved addresses, follows at most 3 redirects, and
   caps size (512 KB) and time (6 s).
6. API → uploaded PDFs: parsed in a separate worker thread (192 MB heap cap, 8 s timeout, text layer only, 10 pages).
7. Public pages: snapshot built by `sanitizeForPublic` (drops private places, strips booking references and notes,
   anonymises travelers). Budgets are private inputs and never part of the shared document.

## Data flow for a plan change

Client command `{baseRevision, requestId, commands}` → schema validation → role check → idempotency reservation →
transaction: lock branch row, compare head, apply pure commands, validate document, insert revision, move head,
invalidate approvals, insert outbox event → commit → dispatcher publishes to Redis `trip:<id>` → hubs fan out to
authorised sockets → clients refetch. Redis loss only delays fan-out; the outbox and `seq` let clients catch up.

## Failure behaviour

| Failure                  | Behaviour                                                                                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Redis down               | API readiness returns 503 `degraded`; writes still commit; outbox drains when Redis returns; rate limiting fails open (`skipOnError`)                                                                                    |
| Worker crash             | BullMQ re-delivers with exponential backoff (stress runs 3 attempts, recap renders 2); the run record shows `queued`/`failed` with the error                                                                             |
| Optimizer down           | Repair uses the TypeScript engine result; the response says "optimizer unavailable; engine result shown"                                                                                                                 |
| AI provider down / quota | Intake returns the deterministic parser result with reason `unavailable` or `quota`                                                                                                                                      |
| Weather provider down    | Each day is labelled `unknown` with a reason ("Forecast unavailable right now", "Too far ahead for a forecast")                                                                                                          |
| Tiles or terrain down    | Not detected automatically. `local` map mode needs no external tiles; in `openfreemap` mode the traveler switches back in settings. Terrain tiles that fail to load are simply missing; low-power mode turns terrain off |
| WebGL unavailable / lost | The map reports a fallback and the 2D view runs the same simulation                                                                                                                                                      |
| Stale client             | 409 `stale_revision` with head revision; never silently overwrites                                                                                                                                                       |
| Socket gap               | `sinceSeq` replay ≤ 500 events, else `resync.required`                                                                                                                                                                   |

## Not built

- OSRM or any other live road routing (travel times are labelled estimates).
- Live rail, bus, air or fare providers.
- OCR of photos or scanned PDFs.
- Geocoding or free-text place search. The PostGIS `place_catalog` table is seeded (`packages/db/prisma/seed.ts`) but
  no API route queries it; generation reads the bundled catalogue instead.

## Proposed AWS topology (see AWS_DEPLOYMENT.md)

Prepared and validated offline; never deployed. Single region (ap-south-1, Mumbai): CloudFront → ALB (HTTPS + WebSockets)
→ ECS Fargate services (web, api, worker, optimizer) in private subnets; RDS for PostgreSQL 17 (PostGIS, pgvector)
Multi-AZ optional; ElastiCache for Redis (Valkey-compatible); S3 private bucket with lifecycle rules; SES for mail;
Secrets Manager; CloudWatch logs/metrics; GitHub OIDC deploy role.
