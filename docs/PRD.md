# Product requirements — RoamTwice

Owner: Abhishek8229 · Source contract: [BUILD_BRIEF.md](BUILD_BRIEF.md) · Status of each item: [PROGRESS.md](PROGRESS.md)

## 1. Problem

Groups plan trips in chat threads and spreadsheets. Nobody can see, before booking, how five
people from three cities actually converge, what each person pays, and which commitment breaks
when one thing changes (a late train, a friend dropping out, rain). Planners show a list of stops;
they do not answer **"If we actually took this trip, what would happen?"**

## 2. Users

| User          | Situation                          | Primary need                                                           |
| ------------- | ---------------------------------- | ---------------------------------------------------------------------- |
| Guest         | First visit, no account            | See the idea work in under two minutes: play, disrupt, repair, undo    |
| Solo traveler | Fixed time, one origin             | Validate a tight itinerary and keep it in their pocket                 |
| Organizer     | Coordinates a group                | Collect private constraints, compare destinations, decide and finalize |
| Participant   | Invited member                     | Give private inputs, propose, vote, see only what they are allowed to  |
| Viewer        | Read-only member (parent, partner) | Follow the plan without editing                                        |
| Moderator     | Community safety                   | Review reports, hide published plans, audit actions                    |

## 3. Product promises

1. The first visit shows a working multi-origin trip on a real globe and map, with no account, payment or keys.
2. Every number shown has a source label (confirmed, user supplied, provider reported, estimated, simulated, unknown).
3. Deterministic code owns time, money and feasibility. AI and the optimizer only propose.
4. A disruption shows its downstream effects and the smallest permitted repair, or says plainly that none exists and what minimum relaxation would work.
5. Private inputs (budget ceilings, home areas, booking references) never reach other members or public pages.
6. Every change is a traceable revision; hypotheses stay isolated until explicitly applied.
7. The same trip works before, during (offline) and after travel.

## 4. Scope (F01–F11)

All eleven capabilities from the brief are in scope. Acceptance IDs map to tests in the matrix below.

| ID  | Capability                      | Acceptance (summary)                                                                                                                                                                                                         |
| --- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F01 | Trip creation and discovery     | Group example, solo time-limited trip and imported booking each reach a validated editable itinerary; ambiguous date / missing fare / unavailable model have recovery paths; a fabricated model fare cannot become confirmed |
| F02 | Geographic 3D playback          | Multi-origin trip plays; camera and speed change; scrub across midnight; group meets; return leg followed; direct seek reproduces time and cost                                                                              |
| F03 | What-if and repair              | One disruption changes several legs and costs; a lock changes the recommendation; impossible scenario yields no false success; undo returns exactly                                                                          |
| F04 | Real-time group planning        | Two editors + viewer concurrently; revoked client loses access; conflicting changes resolved explicitly; private inputs absent from unauthorized payloads                                                                    |
| F05 | Multi-city meeting optimization | Changing one deadline reshuffles or eliminates options; explains why the cheapest destination yields less shared time                                                                                                        |
| F06 | Feasibility engine              | Late museum arrival, impossible transfer, insufficient beds and incomplete fare each produce a distinct result with an action                                                                                                |
| F07 | Branching and comparison        | Divergent branches, merge independent changes, resolve conflicts, revalidate, restore without losing history                                                                                                                 |
| F08 | Preferences and profile         | A rest constraint influences the itinerary; trip-only override stays local; declining a learned suggestion leaves later trips unaffected                                                                                     |
| F09 | Statistical stress testing      | 1,000 scenarios reproducible; counts reconcile; cancellation releases resources; paired branch comparison                                                                                                                    |
| F10 | Travel companion                | Download, offline open, record expense and check-in, reconnect twice without duplication, reject a conflict safely, settle                                                                                                   |
| F11 | Wrapped, memories, community    | Reconcile, private preview, render and play exported video, share approved version, revoke, fork only permitted data                                                                                                         |

## 5. Constraints

- India-first (INR, Asia/Kolkata, Indian city names), designed for other currencies, zones and regions.
- Runs locally with free, redistributable data: Natural Earth, an OpenStreetMap extract, self-hosted glyphs.
- No bookings, payments, money movement, contacting real travelers or AWS deployment in this build.
- WCAG 2.2 AA target; reduced motion and low-power modes; complete 2D fallback.

## 6. Measurable outcomes

| Outcome                  | Target                                              | Evidence                                                            |
| ------------------------ | --------------------------------------------------- | ------------------------------------------------------------------- |
| Guest completes the loop | < 2 min, no sign-in                                 | `apps/web/e2e/guest.spec.ts`                                        |
| Repair correctness       | 36/36 Jaipur states match oracle                    | `packages/fixtures/test/jaipur.test.ts`, `services/optimizer/tests` |
| Seek feedback            | p95 < 100 ms (local)                                | perf benchmark (pending, see PROGRESS)                              |
| Ordinary edit            | p95 < 250 ms on 7-day/10-traveler/100-event fixture | perf benchmark (pending)                                            |
| 1,000-run stress job     | ≤ 30 s on reference worker                          | worker smoke: 1,000 runs in 1.7 s (dev laptop, no repair)           |
| Peer edit visibility     | p95 < 500 ms, 10 rooms × 5 clients                  | k6 scenario (pending)                                               |
| Privacy                  | 0 leaks of seeded secrets                           | API integration privacy test                                        |

## 7. Exclusions

Live booking and payment, money transfer between travelers (settlement is acknowledged only),
scraping unsupported sources, guaranteed live schedules without an authorized provider, voice
chat (optional extension, deferred by scope), production deployment.

## 8. Traceability

The feature-to-stage-to-test matrix lives in [ROADMAP.md](ROADMAP.md#feature-to-test-matrix) and
the verified state per row in [PROGRESS.md](PROGRESS.md).
