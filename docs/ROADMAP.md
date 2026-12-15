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

Test files that exist in the repository, mapped from what each test does. A file listed here proves only that
the test exists; [PROGRESS.md](PROGRESS.md) records which runs passed.

How they run:

- **Unit/property** (`pnpm test`): `packages/*/test/*.test.ts` and `apps/api/test/safe-fetch.test.ts`.
- **Integration** (`pnpm test:integration`, real Postgres and Redis): `apps/api/test/integration/api.test.ts` and
  `packages/db/test/integration/schema.test.ts`.
- **Optimizer** (`pnpm test:optimizer`): `services/optimizer/tests/test_solver.py`.
- **Browser** (`pnpm test:e2e`, `apps/web/e2e/*.spec.ts`). Playwright projects in `apps/web/playwright.config.ts`:
  `chromium` runs every spec except `mobile.spec.ts`; `mobile` (Pixel 7) runs only `mobile.spec.ts`; `firefox` and
  `webkit` run only `crossbrowser.spec.ts`.
- `apps/web` and `apps/worker` have no unit tests.

| Feature                      | Stages   | Unit/property                                                                                                                                                                                                             | Integration (`api.test.ts` describe blocks)                                                   | Browser                                                                                                  |
| ---------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| F01 Creation and discovery   | 5, 10    | `domain/test/intake.test.ts`, `domain/test/generate.test.ts`, `fixtures/test/edits.test.ts`, `fixtures/test/group.test.ts` (intake answers), `domain/test/primitives.test.ts` (provenance), `api/test/safe-fetch.test.ts` | optional intake model; itinerary generation; conversational edits; booking imports (PDF)      | `discover.spec.ts`, `generate.spec.ts`, `edits.spec.ts`, `imports.spec.ts`                               |
| F02 Playback                 | 3, 7     | `simulation/test/playback.test.ts`                                                                                                                                                                                        | —                                                                                             | `playback.spec.ts`, `guest.spec.ts`, `mobile.spec.ts`, `a11y.spec.ts` (keyboard), `crossbrowser.spec.ts` |
| F03 What-if and repair       | 6, 9, 11 | `fixtures/test/jaipur.test.ts` (36 states, boundaries, solver proposals revalidated); `test_solver.py`                                                                                                                    | what-if and repair over the API; optional repair solver                                       | `guest.spec.ts`, `studio.spec.ts`, `a11y.spec.ts`, `mobile.spec.ts`, `crossbrowser.spec.ts`              |
| F04 Group planning           | 4, 12    | `domain/test/decisions.test.ts`                                                                                                                                                                                           | collaboration, roles and privacy (invites, roles, private budgets, approvals, decision rules) | `roles.spec.ts`, `decisions.spec.ts`, `studio.spec.ts` (invite, live updates, removal)                   |
| F05 Meeting optimisation     | 5, 9     | `fixtures/test/group.test.ts`                                                                                                                                                                                             | itinerary generation (from the group comparison)                                              | `discover.spec.ts`, `generate.spec.ts`                                                                   |
| F06 Feasibility              | 6, 9     | `domain/test/feasibility.test.ts`, `fixtures/test/jaipur.test.ts` (17:45 / 17:46 boundary), `domain/test/primitives.test.ts` (intervals, shared time)                                                                     | revisions (invalid plans rejected with field issues)                                          | `guest.spec.ts` (impossible case), `profile.spec.ts` (profile limit reported)                            |
| F07 Branching and comparison | 8, 13    | — (no unit test for `domain/src/merge.ts`)                                                                                                                                                                                | branches and merge; revisions, stale writes and idempotency                                   | `branches.spec.ts`, `merge-conflict.spec.ts`, `studio.spec.ts` (restore history)                         |
| F08 Preferences and profile  | 4, 9, 15 | `domain/test/learn.test.ts`, `domain/test/feasibility.test.ts` (sitting, overnight bus, meals, rest), `domain/test/generate.test.ts` (free-time preference)                                                               | profile defaults; post-trip learning                                                          | `profile.spec.ts`                                                                                        |
| F09 Stress testing           | 9, 14    | `simulation/test/stress.test.ts`                                                                                                                                                                                          | —                                                                                             | `stress.spec.ts`                                                                                         |
| F10 Travel companion         | 15       | `domain/test/replan.test.ts`, `domain/test/primitives.test.ts` (expenses, duplicate replay, settlement)                                                                                                                   | expenses and offline sync; `schema.test.ts` (offline expense client ID unique per trip)       | `travel.spec.ts`, `offline.spec.ts`, `permissions.spec.ts`, `mobile.spec.ts`                             |
| F11 Wrapped and community    | 16       | `story/test/recap.test.ts`                                                                                                                                                                                                | public sharing and forks                                                                      | `memories.spec.ts`, `fork.spec.ts`, `moderation.spec.ts`                                                 |

Cross-cutting: `api.test.ts` "identity and isolation" (stage 4) and "revisions, stale writes and idempotency" (stage 8);
`schema.test.ts` (extensions, no migration drift, uniqueness and cascade constraints, PostGIS radius queries, least-privilege
role); `a11y.spec.ts` (axe on guest and signed-in screens); `crossbrowser.spec.ts` (landing, guest what-if, sign-up with
email verification).

### Browser specs

| Spec                     | What it checks                                                                                                                                         | Features      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------- |
| `a11y.spec.ts`           | No serious axe violations on guest and signed-in screens; keyboard-only timeline, seek, play/pause and what-if                                         | F02, F03      |
| `branches.spec.ts`       | Branch an alternative, change it, compare and merge; both histories kept                                                                               | F07           |
| `crossbrowser.spec.ts`   | Landing globe or list fallback; guest late-start what-if; sign-up, email verification, dashboard                                                       | F02, F03      |
| `decisions.spec.ts`      | Decision rule, visible tie, destination proposal, anchored comment, stale votes, approval and finalise                                                 | F04           |
| `discover.spec.ts`       | Group intake answers change an explained destination comparison; unsupported origin explains the coverage gap                                          | F01, F05      |
| `edits.spec.ts`          | A described change is previewed, explained and applied on confirmation                                                                                 | F01           |
| `fork.spec.ts`           | Fork a public plan onto new dates with private inputs; re-checks requested                                                                             | F11           |
| `generate.spec.ts`       | Group comparison becomes a saved multi-origin trip; solo request with a date generates plans a guest can preview                                       | F01, F05      |
| `guest.spec.ts`          | Guest plays the Jaipur sample, disrupts, repairs, locks and undoes; the impossible case does not claim success                                         | F02, F03, F06 |
| `imports.spec.ts`        | An imported booking becomes a confirmed, editable fixed departure                                                                                      | F01           |
| `memories.spec.ts`       | Recap renders a vertical video; a share can be revoked                                                                                                 | F11           |
| `merge-conflict.spec.ts` | A conflicting change must be resolved before merging; the choice is kept                                                                               | F07           |
| `mobile.spec.ts`         | Phone size: simulator panels sheet, play/pause, what-if; Travel Mode next stop, check-in and expense                                                   | F02, F03, F10 |
| `moderation.spec.ts`     | A reported public plan is reviewed and hidden by a moderator                                                                                           | F11           |
| `offline.spec.ts`        | Travel Mode reopens after an offline reload                                                                                                            | F10           |
| `permissions.spec.ts`    | Travel Mode keeps working when location permission is denied                                                                                           | F10           |
| `playback.spec.ts`       | Play/pause, midnight scrub, seek equals stepping, speed, follow a traveler, 2D fallback without WebGL, graphics settings persist                       | F02           |
| `profile.spec.ts`        | A saved walking limit shapes a new trip; post-trip suggestions are saved only when accepted                                                            | F08, F06      |
| `roles.spec.ts`          | Owner, editor and viewer in separate contexts see the plan with the right powers                                                                       | F04           |
| `stress.spec.ts`         | Reproducible, explainable, cancellable stress runs; two versions compared under the same draws, with sensitivity                                       | F09           |
| `studio.spec.ts`         | Copy the sample, repair on the server, restore history; invited traveler sees live updates and loses access when removed                               | F03, F04, F07 |
| `travel.spec.ts`         | Network loss without duplicate payments; labelled weather, reminders, offline checklist; replan from a late check-in; sign-out purges the offline copy | F10           |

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
