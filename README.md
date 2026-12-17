# RoamTwice

**Live your trip before you take it.**

RoamTwice plays a group trip on a real map before anyone books it: where each person goes, when
their paths meet, what each person pays and which commitments are at risk. Change one assumption —
a friend cancels, the train is late, it rains — watch the consequences, compare a repair and decide
together. The same trip then works offline while travelling and becomes a private recap afterwards.

> Status: active development. [docs/PROGRESS.md](docs/PROGRESS.md) is the source of truth for what is verified.

## Try it

- **Guest demo, no account:** start the app and open <http://localhost:3000/play/jaipur> (or click _Try a simulation_).
  Pick "A friend cancels → Ishaan" and slide "Sunday starts late by" to 90 min. The 18:30 train turns red; the smallest
  fix (skip the rooftop café, ₹7,800 each) and an alternative appear. Lock the café to see a different repair.
- All sample data is synthetic and labelled _Sample_. Nothing is booked or paid.

## Local setup

Prerequisites: Node 24 LTS (`.nvmrc`), pnpm 12 (`corepack enable`), Docker with Compose v2, and `uv` for the
optional optimizer. Windows (native PowerShell), macOS and Linux are supported.

```bash
git clone https://github.com/Abhishek8229/RoamTwice.git && cd RoamTwice
pnpm install --frozen-lockfile
cp .env.example .env          # then replace BETTER_AUTH_SECRET and APP_ENCRYPTION_KEY (see comments)
pnpm run doctor               # checks versions, .env, ports and services without printing secrets
pnpm infra:up                 # Postgres 17 + PostGIS + pgvector, Redis, SeaweedFS (S3); waits for health
pnpm db:generate              # Prisma client
pnpm db:migrate               # prisma migrate deploy, as the owner role (MIGRATION_DATABASE_URL)
pnpm db:seed                  # place catalogue rows; safe to run twice
pnpm dev                      # web :3000, API :4000, worker (health on :4100)
```

Use `pnpm run doctor`, not `pnpm doctor`: the bare form runs pnpm's own built-in command.

Open <http://localhost:3000>. The guest sample requires no credentials.
Stop with `Ctrl+C` and `pnpm infra:down`. Add `-v` to `docker compose down` only if you want to wipe local data.

### Host ports

All ports come from `docker-compose.yml` and can be overridden with the variable shown before `pnpm infra:up`
(then update the matching URL in `.env`).

| Service                      | Host port | Override          | Started by                                     |
| ---------------------------- | --------- | ----------------- | ---------------------------------------------- |
| Postgres (PostGIS, pgvector) | 25432     | `POSTGRES_PORT`   | `pnpm infra:up`                                |
| Redis                        | 26379     | `REDIS_PORT`      | `pnpm infra:up`                                |
| S3 API (SeaweedFS)           | 28333     | `S3_PORT`         | `pnpm infra:up`                                |
| Optimizer (Python OR-Tools)  | 28090     | `OPTIMIZER_PORT`  | `docker compose --profile optimizer up -d`     |
| Prometheus                   | 29090     | `PROMETHEUS_PORT` | `docker compose --profile observability up -d` |
| Grafana                      | 23000     | `GRAFANA_PORT`    | `docker compose --profile observability up -d` |

The web app (3000), API (4000) and worker health server (4100, `WORKER_HEALTH_PORT`) run on the host, not in Docker.

### Production-style run

There is no single root `start` script. Build once, migrate, then start the three processes:

```bash
pnpm build
pnpm db:migrate
pnpm --filter @roamtwice/api start      # node dist/index.js on API_PORT (4000)
pnpm --filter @roamtwice/worker start   # node dist/index.js; health on WORKER_HEALTH_PORT (4100)
pnpm --filter @roamtwice/web start      # next start --port 3000
```

The API and worker load the root `.env`. The web app reads `API_INTERNAL_URL` and `NEXT_PUBLIC_*` from the process
environment; Next.js does not load the root `.env`, and `NEXT_PUBLIC_*` values are fixed at build time. The defaults
match local development.

## Google sign-in and guest invitations

Owners use one **Continue with Google** flow for both creating and returning to an account. Configure
a Google OAuth **Web application** using the [Google provider setup](https://better-auth.com/docs/authentication/google).
Register `http://localhost:3000/api/auth/callback/google` for local development, and
`https://<your-domain>/api/auth/callback/google` for deployment, matching `NEXT_PUBLIC_APP_URL`.
Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the server's ignored `.env` for local use, then
restart the API. Never use a `NEXT_PUBLIC_` key prefix or commit the secret. If both credentials are
absent, the sample remains usable and owner sign-in explains that Google is not configured.

In Trip Studio's Group tab, create a link and share the link or let a traveler scan its QR code.
Visitors choose a display name and join without email, an account or a Google sign-in. They keep the
invite's role and reach the same trip from the same browser session. QR codes are generated locally.

Existing password sign-ins are disabled. The migration removes password credentials and revokes
password-only sessions without deleting owners or their trips. Existing owners should use the Google
account with the same verified email address. If that address cannot be used with Google, contact the
instance operator before migrating; there is no automatic account transfer to a different address.

## Optional settings and credentials

None of these are needed for local development. Names match `.env.example`. The API validates most of them in
`apps/api/src/env.ts`; `MODERATOR_EMAILS` is read directly in `apps/api/src/lib/moderation.ts` and `NEXT_PUBLIC_MAP_MODE`
by the web app.

| Variable                                                          | Effect                                                                                                                                                                                                                            |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AI_PROVIDER`, `AI_MODEL`, `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | Optional AI intake ("Refine with AI"). `AI_PROVIDER` is `openai` or `anthropic`; the model is used only when the provider, model ID and the matching key are all set. `AI_MAX_REQUESTS_PER_USER_PER_DAY` (default 30) caps calls. |
| `OPTIMIZER_URL`                                                   | Base URL of the optional OR-Tools service, e.g. `http://localhost:28090`. Unset: the TypeScript repair search is used alone.                                                                                                      |
| `WEATHER_MODE`                                                    | `fixture` (default, deterministic sample weather labelled simulated), `live` (Open-Meteo forecast, no key, `OPEN_METEO_URL`), or `disabled`.                                                                                      |
| `MODERATOR_EMAILS`                                                | Comma-separated emails allowed to review community reports at `/moderation`. Everyone else gets 404.                                                                                                                              |
| `METRICS_TOKEN`                                                   | Enables `GET /api/v1/metrics` (Prometheus format) for requests with `Authorization: Bearer <token>`. Unset: 404.                                                                                                                  |
| `NEXT_PUBLIC_MAP_MODE`                                            | `local` (bundled map data, works offline) or `openfreemap` (live vector tiles, no key).                                                                                                                                           |

`docker compose --profile observability up -d` starts Prometheus, which scrapes the API metrics endpoint on
`host.docker.internal:4000` with the token in [infra/observability/prometheus.yml](infra/observability/prometheus.yml)
(it must equal `METRICS_TOKEN`), and Grafana with Prometheus provisioned as its data source. The worker has no metrics
endpoint.

## Verification

| Command                 | What it runs                                                                                   |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| `pnpm test`             | Unit and property tests (domain, simulation, fixtures incl. the 36-state Jaipur oracle)        |
| `pnpm test:integration` | API and database against real Postgres/Redis (isolated `roamtwice_test` database)              |
| `pnpm test:optimizer`   | Python CP-SAT solver vs exhaustive oracle                                                      |
| `pnpm test:e2e`         | Playwright browser journeys; needs `pnpm build` (runs the API, worker and web `start` scripts) |
| `pnpm verify`           | Everything CI runs, in order, with a JSON report in `reports/local/`                           |

The feature-to-test matrix is in [docs/ROADMAP.md](docs/ROADMAP.md).

## Architecture

Modular monolith: `apps/web` (Next.js + MapLibre globe/map), `apps/api` (Fastify + Better Auth + WebSockets), `apps/worker`
(BullMQ jobs), `services/optimizer` (Python OR-Tools), and packages `domain`, `simulation`, `contracts`, `db`, `fixtures`,
`story`. See [HLD](docs/HLD.md) and [LLD](docs/LLD.md).

## Current limitations

- No live rail, bus, air or fare provider is integrated. Fares come from the labelled sample corridors (Delhi, Lucknow
  and Jaipur origins) or from quotes users enter; otherwise prices stay unknown.
- Photos are not read (no OCR). Booking details in an image are entered by hand; PDFs are read only when they have a
  text layer.
- No AI key was supplied during development, so AI intake has not been tested against a real provider. Without a key the
  deterministic parser is used.
- OSRM road routing is not built. Travel times in generated plans are labelled
  estimates from straight-line distance; the Jaipur sample uses precomputed OpenStreetMap paths for city legs and
  labelled schematic corridors between cities.
- Street-level map detail exists for Jaipur only; generated itineraries cover the 8 destinations in the OpenStreetMap
  place catalogue.
- The AWS deployment is prepared and validated offline but has never been run against an account.

## Documentation

Product: [PRD](docs/PRD.md) · [User flows](docs/USER_FLOW.md) · [Research](docs/RESEARCH.md) · [Design system](docs/DESIGN_SYSTEM.md)
Engineering: [Tech stack](docs/TECH_STACK.md) · [HLD](docs/HLD.md) · [LLD](docs/LLD.md) · [Database](docs/DATABASE.md) · [API spec](docs/API_SPEC.md) · [Providers](docs/API_RESEARCH.md)
Operations: [AWS deployment](docs/AWS_DEPLOYMENT.md) · [Runbook](docs/RUNBOOK.md) · [Performance](docs/PERFORMANCE.md)
Delivery: [Roadmap](docs/ROADMAP.md) · [Progress](docs/PROGRESS.md) · [Project instructions](CLAUDE.md)

## Troubleshooting

| Symptom                                     | Fix                                                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Map area is black / "Worker failed to load" | Run `pnpm --filter @roamtwice/web predev` (copies the MapLibre worker to `public/maplibre`) |
| `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`    | pnpm 12 refuses packages published < 24 h ago; keep the lockfile or wait                    |
| `ERR_PNPM_IGNORED_BUILDS`                   | Add the package to `allowBuilds` in `pnpm-workspace.yaml` only if you trust it              |
| Port in use                                 | Override the port variable from the table above before `pnpm infra:up` and update `.env`    |
| `pnpm doctor` prints pnpm's own report      | Use `pnpm run doctor`                                                                       |
| 2D map instead of 3D                        | WebGL unavailable or disabled in settings; the 2D view uses the same simulation             |

## License

Code: Apache-2.0 ([LICENSE](LICENSE)). Map data: Natural Earth (public domain) and © OpenStreetMap contributors (ODbL) —
see [apps/web/public/geo/ATTRIBUTION.md](apps/web/public/geo/ATTRIBUTION.md). Fonts are OFL.
