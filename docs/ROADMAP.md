# Roadmap

Stages follow Section 15 of the brief. Current execution state lives in [PROGRESS.md](PROGRESS.md).

| #   | Stage                               | Depends on | Gate (exit)                                                                                               |
| --- | ----------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------- |
| 1   | Repository, setup, CI               | —          | Clean checkout installs, starts, migrates, seeds, tests, builds; failing check visible in CI              |
| 2   | Design system                       | 1          | Components work with keyboard/touch/zoom/reduced motion; reviewed screenshots                             |
| 3   | Landing + globe                     | 2          | Explore a destination, keep a query, enter a sample without auth; list/flat fallback                      |
| 4   | Identity, profiles, dashboard       | 1          | Claim a draft once, resume, preferences, delete, sign out; isolation                                      |
| 5   | Maps, providers, discovery          | 3, 6       | Sourced journey end to end; multi-origin comparison; provider failure recovery; no fabricated connections |
| 6   | Deterministic engine                | 1          | Identical inputs → identical outputs; time/money/dependency/shared-time tests                             |
| 7   | Geographic playback                 | 3, 6       | Full journey desktop + mobile; no drift; perf measured; no credentials                                    |
| 8   | Trip Studio + revisions             | 4, 6, 7    | Edit, reload, restore, stale write, ID-guess protection                                                   |
| 9   | Expenses, feasibility, optimisation | 6, 8       | Model-free build/price/validate/improve; solver timeout and unknown cost visible                          |
| 10  | AI creation + imports               | 5, 9       | Group example → explained alternatives; unsupported links recover; invalid claims rejected                |
| 11  | What-if + repairs                   | 6, 7       | 36 Jaipur cases; preview/reject/lock/re-solve/recover; infeasible case                                    |
| 12  | Multiplayer                         | 4, 8       | Multiple contexts converge; revoked member loses access; private values absent                            |
| 13  | Branching + approval                | 8, 12      | Diverge, compare, merge, restore; stale approvals cannot finalise                                         |
| 14  | Stress testing                      | 6, 9       | 1,000 runs reproducible; inspect failure; cancel; worker restart; measured                                |
| 15  | Travel Mode                         | 8, 9       | Phone-size travel day through network loss; duplicate sync; consent; cache purge                          |
| 16  | Wrapped + community                 | 13, 15     | Private story + video; sanitised publish; fork; revoke verified by a visitor                              |
| 17  | Hardening + AWS readiness           | all        | Evidence-backed checklist; IaC validated offline; no cloud resources created                              |

## Feature-to-test matrix

| Feature | Stages   | Automated evidence                                                                                     | Browser evidence              |
| ------- | -------- | ------------------------------------------------------------------------------------------------------ | ----------------------------- |
| F01     | 5, 10    | `domain/test/intake.test.ts`; `primitives.test.ts` (model fare downgrade); `api` discover route        | `/plan/new` journey (pending) |
| F02     | 3, 7     | `simulation/test/playback.test.ts` (seek = play, midnight, prepaid, meeting, return leg, missed train) | `guest.spec.ts`               |
| F03     | 6, 9, 11 | `fixtures/test/jaipur.test.ts` (36 states + boundaries), `optimizer/tests`, API repair test            | `guest.spec.ts` (both tests)  |
| F04     | 4, 12    | API: roles, invite single-use, removal → 404, private budget leak search                               | multi-context spec (pending)  |
| F05     | 5, 9     | `ranking` tests (pending), API discover                                                                | `/discover` spec (pending)    |
| F06     | 6, 9     | `domain/test/feasibility.test.ts`                                                                      | Checks tab in guest spec      |
| F07     | 8, 13    | API merge test (conflict, resolution, two parents, history kept)                                       | compare spec (pending)        |
| F08     | 4, 9, 15 | engine sitting/overnight/walking rules                                                                 | settings spec (pending)       |
| F09     | 9, 14    | `simulation/test/stress.test.ts`, worker smoke                                                         | stress page spec (pending)    |
| F10     | 15       | API sync idempotency test, `domain` expenses tests                                                     | offline spec (pending)        |
| F11     | 16       | API publish/fork/revoke test                                                                           | memories spec (pending)       |

## Risks

| Risk                               | Mitigation                                                       |
| ---------------------------------- | ---------------------------------------------------------------- |
| No authorised Indian rail/fare API | User-supplied quotes + labelled samples; owner decision recorded |
| Public Overpass instability        | Cached, reproducible extract; self-hosted Overpass for refresh   |
| WebGL variance on low-end phones   | Low-power mode, 2D fallback, measured fps                        |
| Video rendering licence            | Canvas + ffmpeg pipeline unless Remotion licence is confirmed    |
| Scope breadth                      | Shared foundations first; ledger keeps unverified items visible  |

## Release priorities

1. Guest loop (F02, F03, F06) — the first-visit promise. 2. Saved trips with revisions and privacy (F04, F07, F08). 3. Discovery (F01, F05). 4. Stress (F09). 5. Travel Mode (F10). 6. Wrapped/community (F11).
