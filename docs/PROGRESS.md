# Progress ledger

Status values: **pending**, **active**, **verified**, **implemented but unverified**, **blocked**, **optional/deferred by scope**.
Evidence references commit subjects (not SHAs of the same commit).

## Stages

| #   | Stage                               | Status  | Evidence / notes                                                                  |
| --- | ----------------------------------- | ------- | --------------------------------------------------------------------------------- |
| 1   | Repository, setup, CI               | active  | Repo initialised (remote was empty). Compose stack healthy locally.               |
| 2   | Design system                       | pending |                                                                                   |
| 3   | Landing + globe                     | pending | Geodata built (Natural Earth + OSM Jaipur).                                       |
| 4   | Identity, profiles, dashboard       | pending |                                                                                   |
| 5   | Maps, providers, discovery          | pending |                                                                                   |
| 6   | Deterministic engine                | active  | `packages/domain` tests: 24 pass; Jaipur 36-state oracle: 46 pass.                |
| 7   | Geographic playback                 | active  | `packages/simulation` playback tests pass (seek = play, midnight, prepaid costs). |
| 8   | Trip Studio + revisions             | pending |                                                                                   |
| 9   | Expenses, feasibility, optimisation | pending |                                                                                   |
| 10  | AI creation + imports               | pending |                                                                                   |
| 11  | What-if + repairs                   | active  | Repair search + relaxations verified by Jaipur oracle. UI pending.                |
| 12  | Multiplayer                         | pending |                                                                                   |
| 13  | Branching + approval                | pending | Three-way merge module written, untested.                                         |
| 14  | Stress testing                      | active  | 1,000-run reproducibility test passes (3.5 s, no repair). Worker pending.         |
| 15  | Travel Mode                         | pending |                                                                                   |
| 16  | Wrapped + community                 | pending |                                                                                   |
| 17  | Hardening + AWS readiness           | pending |                                                                                   |

## Environment findings

- Docker Hub `minio/minio` images are no longer pullable (pull access denied); local S3 uses SeaweedFS 3.85 (Apache-2.0).
- `postgis/postgis:17-3.5` is built on Debian bullseye whose PGDG repo returns 404; the local image is `pgvector/pgvector:0.8.0-pg17` + `postgresql-17-postgis-3`.
- Public Overpass mirrors are intermittently overloaded; `pnpm geodata` caches downloads and treats optional layers as non-fatal. The Delhi–Jaipur rail query has not succeeded yet, so that leg is a labelled schematic corridor.
- `gh` CLI is not installed; CI status is read through the public GitHub REST API.

## Next action

Finish stage 1: Prisma schema + migration, API health path, worker job round-trip, web shell, CI workflow, twelve planning documents.
