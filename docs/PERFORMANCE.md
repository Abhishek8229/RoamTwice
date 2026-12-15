# Performance measurements

Targets come from the brief (section 16). A number here is evidence only because it was measured;
rerun the commands below after changes that touch the engine, playback or the map.

## Reference machine and method (2026-12-15)

- AMD Ryzen 7 5800H (8 cores / 16 threads), Radeon integrated GPU, 15 GB RAM, Windows 11, Node 24.13.1.
- Production builds (`pnpm build`, `next start`, `node dist/index.js`), local Compose services.
- Browser: Playwright Chromium. "Software" runs use SwiftShader (WebGL on the CPU, as on machines
  without a usable GPU); "GPU" runs use ANGLE on Direct3D 11 with the integrated Radeon.
- Mobile profile: Pixel 7 viewport, 4× CPU slowdown, 150 ms RTT, 1.6 Mbps down (Fast-3G-like).

Commands: `pnpm bench` (engine, playback index, repair, stress) and
`node apps/web/e2e/perf.mjs` (`PERF_GPU=1` for the GPU run) with the production servers running.

## Engine and playback (`pnpm bench`)

Fixture: `largePlan()` in `packages/fixtures/src/large.ts` — 7 days, 10 travelers, 98 events,
50 charges (synthetic).

| Measure                                    | Result                  | Target          |
| ------------------------------------------ | ----------------------- | --------------- |
| Edit + full re-evaluation (200 edits)      | p50 2.5 ms, p95 4.2 ms  | p95 < 250 ms ✅ |
| Build playback index                       | 2.6 ms                  | -               |
| Seek: scene at time t (2,000 seeks)        | p95 0.01 ms, max 0.9 ms | p95 < 100 ms ✅ |
| Repair search, Jaipur, 15-180 min delays   | p50 27 ms, p95 59 ms    | -               |
| Stress, 1,000 runs, Jaipur                 | 1.5 s                   | completes ✅    |
| Stress, 1,000 runs, 7-day/10-traveler plan | 2.7 s                   | completes ✅    |

## Browser (`apps/web/e2e/perf.mjs`)

| Measure                                    | Software WebGL               | GPU (integrated)     | Target               |
| ------------------------------------------ | ---------------------------- | -------------------- | -------------------- |
| Playback frame rate, desktop 1440×900      | 19.4 fps (p95 frame 67 ms) ¹ | 53.5 fps (p95 33 ms) | 60 laptop / 30 phone |
| Seek feedback (key → scrubber updated)     | p50 38 ms, p95 60 ms ¹       | p50 15 ms, p95 21 ms | p95 < 100 ms ✅      |
| Landing LCP / CLS, desktop                 | 148 ms / 0.007               | -                    | ≤ 2.5 s / ≤ 0.1 ✅   |
| Landing LCP / CLS, mobile profile          | 1.10 s / 0 (was 2.11 s)      | -                    | ≤ 2.5 s ✅           |
| Sample simulator LCP / CLS, desktop        | 164 ms / 0.014               | -                    | ✅                   |
| Sample simulator LCP / CLS, mobile profile | 1.03 s / 0.087 (was 5.17 s)  | -                    | ≤ 2.5 s ✅           |

LCP figures are medians of several runs (`perf.mjs` now records the LCP element). Before the
fix the simulator's LCP element was the map attribution, painted only after MapLibre loaded; the
hero copy and simulator HUD now paint in the first frame, MapLibre's CSS loads with the map chunk,
the landing globe data is built on the server, and the mono font is no longer preloaded.

¹ After automatic quality adaptation. Before it, software rendering ran at 2.1 fps with
p95 seek feedback of 816 ms. The map now detects software renderers (and sustained frames slower
than 50 ms) and switches to light graphics: no terrain or 3D buildings, 1× pixel ratio, no
antialiasing. It tells the traveler and Settings can override it.

## Collaboration load (`pnpm bench:collab 6 5 10`)

Six trips with five signed-in members each (30 WebSockets on one API process), every member
sending 20 cursor moves at about 10 Hz, then each trip's owner committing 10 edits while the other
rooms do the same. Local production API, Postgres and Redis in Docker on the reference machine.

| Measure                                         | Result                          |
| ----------------------------------------------- | ------------------------------- |
| Revision commit (request to response)           | p50 222 ms, p95 460 ms          |
| Commit to every other member's socket           | p50 263 ms, p95 490 ms, max 676 |
| Revisions delivered                             | 240 of 240 expected             |
| Cursor fan-out (send to other members' sockets) | p50 13 ms, p95 55 ms            |

The brief sets no numeric target here. Commit time is dominated by validation and a full engine
evaluation inside the transaction. Sign-up of the 30 accounts is paced by auth rate limits and is
not part of the measurement. A 10-room run was not completed: from one address the per-IP auth and
invite limits stretch setup past 15 minutes.

## Known gaps

- GPU playback reached 53.5 fps on an integrated GPU, below the 60 fps laptop target.
- No real mid-range phone was available; the mobile figures come from emulation and CPU throttling,
  not a device.
- No field data (p75 INP) exists; there is no deployment.
