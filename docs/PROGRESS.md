# Progress ledger

Status: **verified** (a check ran and asserted the requirement through the UI where one exists) · **implemented but unverified** · **active** · **pending** · **blocked** · **optional/deferred by scope**.
Backend-only work is never counted as a completed end-to-end feature.

## CI

| Ref                                                | Result                                                                                                                                                                                                  |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main` e26c81a (merge of fix/db-integration-tests) | ✅ all steps green (format, secrets, gitleaks, lint, typecheck, unit, migrate, seed ×2, integration, optimizer, build, browser smoke)                                                                   |
| `main` 5efcad7, 3cf3781, 22ec5a6                   | ❌ earlier failures: Prettier flagged gitleaks' `results.sarif`; then `packages/db` declared an integration config that did not exist. Both fixed at the root (see commits "fix(ci): …", "fix(db): …"). |
| Rule                                               | Feature branches are merged only after their own CI run is green; main is re-checked after every merge.                                                                                                 |

## Features (F01–F11)

| ID                       | Status                                   | UI evidence                                                                                                                               | Automated evidence                                                                                                                     | Gaps                                                                                                  |
| ------------------------ | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| F01 Creation & discovery | active                                   | `/plan/new` (interpretation with spans, questions), `/discover`                                                                           | `domain/test/intake.test.ts`                                                                                                           | Imports UI (booking upload → confirm fields) and the optional AI adapter not built; no live provider  |
| F02 Playback             | verified (guest + studio)                | `/play/jaipur`, Trip Studio                                                                                                               | `simulation/test/playback.test.ts`, `e2e/guest.spec.ts`                                                                                | fps/seek latency not yet measured                                                                     |
| F03 What-if & repair     | verified                                 | guest sandbox + Trip Studio (server preview/apply)                                                                                        | 36-state oracle, optimizer tests, API test, `guest.spec.ts`, `studio.spec.ts`                                                          | —                                                                                                     |
| F04 Group planning       | verified (core)                          | Group tab: roles, single-use invites, private inputs, votes, approvals, finalise, comments; live updates                                  | API privacy/roles tests; `studio.spec.ts` (two contexts, live edit, removal → redirect + 404)                                          | cursors on map not drawn; voice deferred by scope                                                     |
| F05 Meeting optimisation | verified                                 | `/discover` with objective switch and deadline toggle                                                                                     | `fixtures/test/group.test.ts`                                                                                                          | browser spec for `/discover` pending                                                                  |
| F06 Feasibility          | verified                                 | Checks tab with rule IDs and jump/repair actions                                                                                          | `domain/test/feasibility.test.ts`                                                                                                      | —                                                                                                     |
| F07 Branching            | verified (API) / implemented (UI)        | History tab (branch, restore), `/trips/:id/compare` (metrics, shared-clock timelines, diff, conflict resolution, merge)                   | API merge test; `studio.spec.ts` restore                                                                                               | browser spec for compare/merge pending                                                                |
| F08 Profile              | implemented but unverified               | `/settings` (profile, personalisation, suggestions accept/decline, display prefs)                                                         | engine sitting/overnight/walking rules                                                                                                 | profile values are not yet applied to new trips' travelers; post-trip suggestion generation not built |
| F09 Stress               | verified (API/worker) / implemented (UI) | Stress tab: run, progress, cancel, counts, histogram + table, causes, failure replay                                                      | `simulation/test/stress.test.ts`; worker run 1,000 in 1.7 s                                                                            | browser spec pending; latency under load not measured                                                 |
| F10 Travel Mode          | verified                                 | `/trips/:id/travel` (next action, check-in, late, skip, quick expense, location consent, missed-stop prompt, calendar, print)             | `e2e/travel.spec.ts` (offline check-in + expense, two reconnects, no duplicates; sign-out purge)                                       | offline _reload_ via service worker only in production builds — not yet browser-tested                |
| F11 Wrapped & community  | verified                                 | `/trips/:id/memories` (story editor, preview, MP4 render, share preview, publish, unpublish), `/explore`, `/p/:slug` (fork, save, report) | `story/test/recap.test.ts`, API publish/fork test, `e2e/memories.spec.ts` (real MP4 `ftyp`, visitor sees sanitised plan, revoke → 410) | moderation UI page not built (API only)                                                               |

## Stages

1 ✅ · 2 active (tokens/components; mobile pass in progress) · 3 implemented (globe, list fallback) · 4 verified (auth UI + API) · 5 active · 6 ✅ · 7 active (perf) · 8 ✅ · 9 active (optimizer not wired into API) · 10 pending (AI, imports) · 11 ✅ · 12 active · 13 active · 14 active · 15 active · 16 active · 17 pending (Dockerfiles, IaC, AWS docs, cost worksheet).

## Environment findings

- MinIO images unavailable → SeaweedFS. SeaweedFS rejects AWS SDK v3 flexible-checksum presigned URLs → checksums set to `WHEN_REQUIRED`.
- PostGIS bullseye image broken → pgvector bookworm + PostGIS 3.7.
- pnpm 12: minimum release age and build allowlist. tsup must keep npm packages external (CJS `pg` inside ESM crashed).
- MapLibre worker served from `/public/maplibre`; `.maplibregl-map` overrides positioning classes.
- WebSocket messages sent before auth completes must be buffered (clients subscribe on open).
- Git author email: repository-local config now uses the GitHub noreply address `121100370+Abhishek8229@users.noreply.github.com` (earlier commits keep the URL value; history not rewritten).

## Next action

Merge `feat/web-surfaces` after its CI is green → mobile pass on remaining screens → imports UI + optional AI adapter (F01) → profile application (F08) → stage 17 (Dockerfiles, Terraform, AWS docs) → performance measurements → final review passes.
