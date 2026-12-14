# RoamTwice — project instructions

RoamTwice lets a group play a trip before taking it: see each person's movement, costs and risks,
change one assumption, compare a repair and decide together. The full build contract is
`docs/BUILD_BRIEF.md`; execution state is `docs/PROGRESS.md`. Read both before changing code.

## Commands (run from the repo root)

| Task                                                           | Command                                                           |
| -------------------------------------------------------------- | ----------------------------------------------------------------- |
| Check prerequisites                                            | `pnpm doctor`                                                     |
| Install                                                        | `pnpm install --frozen-lockfile`                                  |
| Local services (Postgres+PostGIS+pgvector, Redis, S3, Mailpit) | `pnpm infra:up` / `pnpm infra:down`                               |
| Migrate / seed                                                 | `pnpm db:migrate` then `pnpm db:seed`                             |
| Run web + API + worker                                         | `pnpm dev` (web http://localhost:3000, API http://localhost:4000) |
| Unit tests                                                     | `pnpm test`                                                       |
| Integration tests (real DB/Redis)                              | `pnpm test:integration`                                           |
| Browser tests                                                  | `pnpm test:e2e`                                                   |
| Optimizer tests                                                | `pnpm test:optimizer`                                             |
| Lint / types / format                                          | `pnpm lint`, `pnpm typecheck`, `pnpm format:check`                |
| Everything CI runs                                             | `pnpm verify`                                                     |
| Rebuild map + route data                                       | `pnpm geodata`                                                    |

## Layout

`apps/web` (Next.js), `apps/api` (Fastify, Better Auth, WebSockets), `apps/worker` (BullMQ jobs),
`services/optimizer` (Python, OR-Tools), `packages/domain` (pure engine), `packages/simulation`
(playback + stress), `packages/contracts` (zod schemas), `packages/db` (Prisma), `packages/fixtures`
(synthetic samples). Pure packages must not import network, DOM, clock or database code.

## Domain invariants (never break)

- Money is integer minor units + ISO currency. Never add across currencies. Allocations sum exactly.
- Instants are epoch ms; keep IANA zone + local intent. Ambiguous local times are resolved explicitly.
- Intervals are half-open `[start, end)`. Last entry is inclusive. Buffer limit is inclusive (17:45 ok, 17:46 not).
- Deterministic code owns truth. AI/optimizer output is revalidated by `@roamtwice/domain` and can
  never be labelled stronger than `estimated` (`fromUntrustedSource`).
- Unknown stays unknown: no zero-minute legs, no invented fares, known subtotals plus omissions.
- Fixed bookings never slide later; missed connections are reported.
- Locks are never changed by repair. Hypothetical scenarios never mutate a saved revision.
- Private inputs (budgets, home locations, booking codes) stay server-side; use `redactIssues` and
  the API redaction layer for every payload, socket frame, export, log and public snapshot.
- Sample data is labelled `simulated` and the trip carries `sample: true`.

## Working loop

Orient (PROGRESS, git log, CI) → specify the smallest traveler-visible outcome → implement with tests
→ exercise in the real app (browser, console, network, refresh) → critique → fix with regression test
→ update docs/PROGRESS → commit → push → verify remote SHA and CI. Never lower a threshold or delete a
failing test to make progress. Record blockers with the observed error and the exact resume step.

## Git rules

- Short-lived branches off `main`, merged with `--no-ff` after checks pass. No force-push.
- Conventional subjects, e.g. `feat(simulation): …`, `fix(expenses): …`, `test(collab): …`.
- Stage files individually; run `pnpm secrets:scan` and relevant tests before committing.
- Never commit `.env`, credentials, private traveler data, transcripts or machine-specific config.

## Delegation limits

No purchases, bookings, contacting real people, repository visibility changes or AWS deployment.
Do not create cloud resources. Live provider checks need explicit owner-supplied credentials.

## Resuming

1. `git status`, `git log --oneline -15`, `git fetch && git status -sb` (divergence?).
2. Read `docs/PROGRESS.md` "Next action". Reproduce the last recorded check.
3. Recover unpushed work, then continue at the earliest unresolved dependency.
