# RoamTwice

**Live your trip before you take it.**

RoamTwice plays a group trip on a real map before anyone books it: where each person goes, when paths
meet, what each person pays and which commitments are at risk. Change one assumption (a friend cancels,
the train is late, it rains) and watch the consequences, then compare a repair and decide together.

> Status: under active development. See [docs/PROGRESS.md](docs/PROGRESS.md) for what is verified.

## Quick start

```bash
pnpm doctor          # checks Node 24, pnpm 12, Docker, Python/uv
pnpm install
pnpm infra:up        # Postgres+PostGIS+pgvector, Redis, S3 (SeaweedFS), Mailpit
cp .env.example .env
pnpm db:migrate && pnpm db:seed
pnpm dev             # http://localhost:3000
```

## Documentation

Product: [PRD](docs/PRD.md) · [User flows](docs/USER_FLOW.md) · [Research](docs/RESEARCH.md) · [Design system](docs/DESIGN_SYSTEM.md)
Engineering: [Tech stack](docs/TECH_STACK.md) · [HLD](docs/HLD.md) · [LLD](docs/LLD.md) · [Database](docs/DATABASE.md) · [API spec](docs/API_SPEC.md) · [API/provider research](docs/API_RESEARCH.md)
Delivery: [Roadmap](docs/ROADMAP.md) · [Progress](docs/PROGRESS.md) · [Project instructions](CLAUDE.md)

## License

Code: Apache-2.0 ([LICENSE](LICENSE)). Map data: Natural Earth (public domain) and © OpenStreetMap
contributors (ODbL), see [apps/web/public/geo/ATTRIBUTION.md](apps/web/public/geo/ATTRIBUTION.md).
