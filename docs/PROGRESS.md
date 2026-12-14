# Progress ledger

Status: **verified** (check ran and asserted the requirement) · **implemented but unverified** · **active** · **pending** · **blocked** · **optional/deferred by scope**.
Evidence cites test files and commit subjects. Last updated with the commit "docs: first full pass of planning documents".

## Stages

| #   | Stage                               | Status                     | Evidence / notes                                                                                                                                                                                                                        |
| --- | ----------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Repository, setup, CI               | active                     | Fresh repo on `main`; Compose stack healthy; migrate + seed (repeatable, 22 PostGIS rows); `pnpm build` passes; CI workflow added. First CI run failed at _Format_ (one unformatted file) — fixed in this branch; re-check after merge. |
| 2   | Design system                       | active                     | Tokens, primitives, evidence chips, sliders, tabs, toasts; screenshots reviewed at 1440×900. Mobile review pending.                                                                                                                     |
| 3   | Landing + globe                     | implemented but unverified | Globe with atmosphere, corridors, comets, keyboard destination list, prompt retained in localStorage. Visual check done at desktop; mobile and low-spec pending.                                                                        |
| 4   | Identity, profiles, dashboard       | active                     | API verified (`apps/api/test/integration/api.test.ts`): verification required, isolation 404s, guest-draft claim once. Web sign-in/dashboard UI pending.                                                                                |
| 5   | Maps, providers, discovery          | active                     | Local map dataset + OSM routes; discovery API (`/api/v1/discover`) on sample corridors. UI and ranking tests pending.                                                                                                                   |
| 6   | Deterministic engine                | verified                   | `packages/domain/test/*` (27 tests) and `packages/fixtures/test/jaipur.test.ts` (46 tests). Incremental recompute not implemented (full evaluation ≈ 0.1 ms).                                                                           |
| 7   | Geographic playback                 | active                     | `packages/simulation/test/playback.test.ts` (seek = play, midnight, prepaid once, convergence, return leg, missed train). Performance measurement pending.                                                                              |
| 8   | Trip Studio + revisions             | active                     | API verified: commit, idempotent replay, key reuse 422, stale 409 with recovery, restore as new revision. Studio UI pending.                                                                                                            |
| 9   | Expenses, feasibility, optimisation | active                     | Feasibility rules verified; expense ledger verified; optimizer service verified (`services/optimizer/tests`). Not yet wired into the API.                                                                                               |
| 10  | AI creation + imports               | active                     | Deterministic intake verified (`domain/test/intake.test.ts`); upload validation endpoints implemented, untested; AI adapter pending.                                                                                                    |
| 11  | What-if + repairs                   | verified (guest)           | 36-state oracle; API preview/apply test; browser `apps/web/e2e/guest.spec.ts` (disrupt → fix → lock → apply → undo → reset; infeasible case).                                                                                           |
| 12  | Multiplayer                         | active                     | Hub implemented; API role/removal/privacy tests pass. Multi-browser convergence test pending.                                                                                                                                           |
| 13  | Branching + approval                | active                     | API merge + approval invalidation + finalize tests pass. Compare UI pending.                                                                                                                                                            |
| 14  | Stress testing                      | active                     | 1,000-run reproducibility test; worker job: 1,000 runs in 1.7 s (dev laptop, repair off, 2026-12-15). UI pending.                                                                                                                       |
| 15  | Travel Mode                         | active                     | Offline pack + sync idempotency verified at API level. PWA/offline UI pending.                                                                                                                                                          |
| 16  | Wrapped + community                 | active                     | Publish/fork/revoke verified at API level. Recap/video pending.                                                                                                                                                                         |
| 17  | Hardening + AWS readiness           | pending                    |                                                                                                                                                                                                                                         |

## Environment findings

- Docker Hub `minio/minio` no longer pullable → SeaweedFS 3.85. PostGIS image on bullseye broken → pgvector 0.8.1 bookworm + PostGIS 3.7.
- Public Overpass mirrors intermittently overloaded; extract cached. Delhi–Jaipur rail query not yet successful (schematic corridor shown as approximate).
- pnpm 12 enforces minimum release age (typescript-eslint pinned to 8.75, prettier 3.10.2) and an install-script allowlist.
- MapLibre worker must be served from `/public/maplibre` under Next 16.
- `gh` CLI is not installed; CI status is read from the public GitHub REST API (public repository).
- Git `user.email` on this machine is set to a URL (`https://github.com/Abhishek8229`); commits use it unchanged. The owner may want to set a real or noreply address.

## Next action

Merge `docs/planning`, confirm CI green on `main`, then build the authenticated web surfaces (sign-in, dashboard, Trip Studio on the API) and discovery UI.
