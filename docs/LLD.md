# Low-level design

## 1. Domain invariants (enforced in code and tests)

| Invariant                                                                                 | Where                                     | Test                                    |
| ----------------------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------- |
| Money is integer minor units; allocation sums exactly; largest-remainder then input order | `money.ts` `allocate`                     | property test, ₹100 → 33.34/33.33/33.33 |
| No cross-currency arithmetic without a `RateFact`                                         | `money.ts`                                | `CurrencyMismatchError` test            |
| Ambiguous/nonexistent local times rejected by default                                     | `time.ts` `toInstant`                     | DST tests (America/New_York)            |
| Half-open intervals; union/intersection/subtraction identities                            | `interval.ts`                             | property test                           |
| Shared transfer subtracted once from shared time                                          | `sharedTime.ts`                           | 09–17 ∩ 11–19 = 6 h; −30 min = 5.5 h    |
| Fixed bookings never move; missed connections are hard issues                             | `engine.ts`                               | feasibility tests                       |
| Unknown duration/fare propagates uncertainty                                              | `engine.ts`                               | feasibility tests                       |
| Locks are never changed by repair                                                         | `engine.ts` `buildEffective`, `repair.ts` | Jaipur lock tests                       |
| Model/optimizer facts ≤ `estimated`                                                       | `provenance.ts` `fromUntrustedSource`     | primitives test                         |

## 2. Schedule engine (`evaluate`)

Inputs: plan document, private inputs, `{scenario, choices, locks}`. Steps:

1. **Effective plan**: apply perturbations (withdraw, day delay, event delay, closure, rain = +20 % road legs and closes weather-sensitive stops, budget cut, stay unavailable, cost increase, missed transport) and chosen levers (swap charge, skip event, shorten event). Lever touching a lock → `R-LOCK-VIOLATION`, ignored.
2. **Topological order** (Kahn; document order as tie-break); cycle → `R-GRAPH-CYCLE`.
3. For each event: `earliest = max(dayStart(+delay), relevant predecessors' end, notBefore)`. Fixed start: start = fixed; compare earliest with `fixed − buffer` (buffer breach) and `fixed` (missed; successors cascade as missed). Opening hours: windows from the event date and the previous date (after-midnight closes), wait to open, last entry inclusive, trim with soft issue if minimum fits, hard otherwise. Rest events end at the next day's start.
4. Per-traveler summaries; overnight restriction, continuous sitting and walking limits; return deadline.
5. Charges: per-person, shared-equal (sorted beneficiaries) or per-room; withdrawn beneficiaries owe their penalty; unknown amount → evidence issue and known subtotal. Capacity check for stays.
6. Private ceilings (inclusive) → `R-BUDGET-CEILING` marked `private`.
7. Issues de-duplicated and ordered by severity → rule order → ID.

Complexity: O(E + D) per evaluation plus charges O(C·T). The 26-event Jaipur plan evaluates in ≈ 0.1 ms; the 16-combination repair in ≈ 2 ms.
Incremental recomputation is not implemented yet: full evaluation is fast enough; an equivalence test will accompany any incremental path.

## 3. Repair search (`findRepairs`)

Eligible levers = document levers + implicit levers from the scenario (skip closed/rained-out stops, swap unavailable stay) − levers touching locks.
≤ 12 levers: enumerate all subsets (oracle). More: increasing subset size (stop one size after the first feasible), with a deadline.
Rank feasible candidates by (changes, lost experience minutes, added spend, lever order). Alternative = next candidate that is neither a subset nor superset of the best.
If none: _closest_ = fewest hard issues, then smallest violation (minutes late + rupees over); relaxations: start earlier by N minutes, accept a smaller buffer (flagged as relaxing a safety margin), unlock specific items (verified by re-running without locks), raise a private ceiling (private), remove a blocked stop.
The Python CP-SAT service solves the same selection as a linear 0/1 program; tests prove identical results on all 36 Jaipur states.

## 4. Playback

`buildPlayback` converts the evaluation into per-traveler segments (stay/move) with polylines and a sorted spend ledger. `sceneAt(t)` binary-searches segments, interpolates position by cumulative distance and heading, and sums spend with `spentAt ≤ t`.
Prepaid charges are spent at trip start and never again. The clock is anchor-based (`anchorSim + (now − anchorReal) × speed`), re-anchored on play/seek/speed/visibility; there is no per-frame accumulation.
Antimeridian: longitude deltas are unwrapped; zero-length paths stay put; duplicate points are removed.

## 5. Stress testing

Shock model v1: day delay, event delay, closure, cost increase, shared rain per day, late participant (modelled as day delay). Each run draws from a substream seeded by `hash(seed, run, shockId)`, so two branches see the same shock values for the same run regardless of event lists. Magnitudes are drawn even when a shock does not fire, keeping streams aligned. Outcomes count yes/no/unknown per question; histogram, percentiles, causes, fragile day and an example failure index are reported. Worker runs in chunks of 50 with cancellation and a 120 s deadline.

## 6. Concurrency

Optimistic concurrency on `branch.headRevisionId` with `SELECT … FOR UPDATE` inside the commit transaction. Idempotency records reserve `(user, key)` before work; replay returns the stored outcome; a different payload is 422.
Invites are consumed under row lock. Guest drafts are claimed under row lock. Outbox drain uses `FOR UPDATE SKIP LOCKED` so several API instances can publish safely.

## 7. Offline sync

The offline pack contains only what the member may see, its revision and `seq`. Commands carry client IDs; `(trip, clientId)` uniqueness makes replays idempotent (expenses, actuals, checklist). Commands referencing stops that no longer exist are rejected and kept visible on the device. Permissions are rechecked on every replay.

## 8. Caching and keys

Engine results carry `inputHash = hash(plan, hashed budgets, options, engine version)`. Scenario previews live in Redis for 30 min keyed by preview ID, bound to `(trip, branch, revision, docHash)`; applying to another revision is a stale write.
