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

## Quick start (fresh clone)

Prerequisites: Node 24 LTS, pnpm 12 (`corepack enable`), Docker with Compose v2, and `uv` for the optional optimizer.
Windows (native PowerShell), macOS and Linux are supported.

```bash
git clone https://github.com/Abhishek8229/RoamTwice.git && cd RoamTwice
pnpm install --frozen-lockfile
cp .env.example .env          # then replace BETTER_AUTH_SECRET and APP_ENCRYPTION_KEY (see comments)
pnpm run doctor               # checks prerequisites, ports and services without printing secrets
pnpm infra:up                 # Postgres 17 + PostGIS + pgvector, Redis, SeaweedFS (S3), Mailpit
pnpm db:generate && pnpm db:migrate && pnpm db:seed
pnpm dev                      # web :3000, API :4000, worker
```

Open <http://localhost:3000>. Sign-up emails (verification, password reset) arrive in Mailpit at <http://localhost:28025>.
Stop everything with `Ctrl+C` and `pnpm infra:down` (add `-v` to `docker compose down` only if you want to wipe local data).

Optional services: `docker compose --profile optimizer up -d` (OR-Tools solver on :28090, set `OPTIMIZER_URL`),
`--profile observability` (Prometheus/Grafana).

## Verification

| Command                 | What it runs                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------- |
| `pnpm test`             | Unit and property tests (domain, simulation, fixtures incl. the 36-state Jaipur oracle) |
| `pnpm test:integration` | API against real Postgres/Redis (isolated `roamtwice_test` database)                    |
| `pnpm test:optimizer`   | Python CP-SAT solver vs exhaustive oracle                                               |
| `pnpm test:e2e`         | Playwright browser journeys (needs `pnpm build` or running dev servers)                 |
| `pnpm verify`           | Everything CI runs, in order, with a JSON report in `reports/local/`                    |

## Architecture

Modular monolith: `apps/web` (Next.js + MapLibre globe/map), `apps/api` (Fastify + Better Auth + WebSockets), `apps/worker`
(BullMQ jobs), `services/optimizer` (Python OR-Tools), and pure packages `domain`, `simulation`, `contracts`, `db`, `fixtures`.
See [HLD](docs/HLD.md) and [LLD](docs/LLD.md).

## Documentation

Product: [PRD](docs/PRD.md) · [User flows](docs/USER_FLOW.md) · [Research](docs/RESEARCH.md) · [Design system](docs/DESIGN_SYSTEM.md)
Engineering: [Tech stack](docs/TECH_STACK.md) · [HLD](docs/HLD.md) · [LLD](docs/LLD.md) · [Database](docs/DATABASE.md) · [API spec](docs/API_SPEC.md) · [Providers](docs/API_RESEARCH.md)
Delivery: [Roadmap](docs/ROADMAP.md) · [Progress](docs/PROGRESS.md) · [AWS deployment](docs/AWS_DEPLOYMENT.md) · [Runbook](docs/RUNBOOK.md) · [Project instructions](CLAUDE.md)

## Troubleshooting

| Symptom                                     | Fix                                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Map area is black / "Worker failed to load" | Run `pnpm --filter @roamtwice/web predev` (copies the MapLibre worker to `public/maplibre`)             |
| `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`    | pnpm 12 refuses packages published < 24 h ago; keep the lockfile or wait                                |
| `ERR_PNPM_IGNORED_BUILDS`                   | Add the package to `allowBuilds` in `pnpm-workspace.yaml` only if you trust it                          |
| Port in use                                 | Override `POSTGRES_PORT`, `REDIS_PORT`, `S3_PORT`, `SMTP_PORT` before `pnpm infra:up` and update `.env` |
| Sign-in says verify email                   | Open the link from Mailpit (<http://localhost:28025>)                                                   |
| 2D map instead of 3D                        | WebGL unavailable or disabled in settings; the 2D view uses the same simulation                         |

## Limitations (current)

- Street-level detail exists for Jaipur only; other places show approximate (dashed) legs.
- No live rail/bus/air schedule or fare provider is integrated; enter quotes manually or use samples.
- The Delhi–Jaipur rail line is a labelled schematic corridor (Overpass rail query pending).
- AI generation is optional and disabled without a configured provider key; the deterministic parser is used instead.

## License

Code: Apache-2.0 ([LICENSE](LICENSE)). Map data: Natural Earth (public domain) and © OpenStreetMap contributors (ODbL) —
see [apps/web/public/geo/ATTRIBUTION.md](apps/web/public/geo/ATTRIBUTION.md). Fonts are OFL.
