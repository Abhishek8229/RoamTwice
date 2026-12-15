/**
 * Engine and playback benchmarks against the brief's targets (section 16):
 *   - local seek feedback p95 < 100 ms   (buildPlayback once, then sceneAt per seek)
 *   - ordinary deterministic edit p95 < 250 ms on a 7-day, 10-traveler, ~100-event plan
 *   - 1,000-run stress job (reported, no target in the brief beyond completing)
 *
 *   pnpm bench            (runs through the API package's tsx; prints JSON)
 */
import os from 'node:os';
import { applyCommand, evaluate, findRepairs, type PlanCommand } from '@roamtwice/domain';
import { JAIPUR_PLAN, JAIPUR_PRIVATE, largePlan } from '@roamtwice/fixtures';
import { buildPlayback, defaultShocks, runStress, sceneAt } from '@roamtwice/simulation';

const pct = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
};
const stats = (xs: number[]) => ({
  n: xs.length,
  p50: +pct(xs, 0.5).toFixed(2),
  p95: +pct(xs, 0.95).toFixed(2),
  max: +Math.max(...xs).toFixed(2),
});
const time = (f: () => unknown) => {
  const t = performance.now();
  f();
  return performance.now() - t;
};

const plan = largePlan();
const priv = {
  budgets: Object.fromEntries(
    plan.travelers.map((t) => [t.id, { amountMinor: 25_000_00, currency: 'INR' }]),
  ),
};
// Warm the JIT the way a running app would be warm.
for (let i = 0; i < 5; i++) evaluate(plan, priv);

// Edits: change one stop's duration and re-evaluate the whole plan (what Trip Studio does).
const editTimes: number[] = [];
let doc = plan;
for (let i = 0; i < 200; i++) {
  const ev = doc.events[(i * 7) % doc.events.length]!;
  const cmd: PlanCommand = {
    type: 'event.update',
    eventId: ev.id,
    patch: { durationMin: ((ev.durationMin ?? 30) % 90) + 15 },
  };
  editTimes.push(
    time(() => {
      doc = applyCommand(doc, cmd);
      evaluate(doc, priv);
    }),
  );
}

// Seeks: index once per result, then random seeks across the trip.
const result = evaluate(plan, priv);
const indexMs = time(() => buildPlayback(plan, result));
const index = buildPlayback(plan, result);
const seekTimes: number[] = [];
for (let i = 0; i < 2000; i++) {
  const t = result.tripStart + (((i * 7919) % 1000) / 1000) * (result.tripEnd - result.tripStart);
  seekTimes.push(time(() => sceneAt(plan, index, t)));
}

// What-if with repair search on the Jaipur reference plan (the guest journey).
const repairTimes: number[] = [];
for (let d = 15; d <= 180; d += 15)
  repairTimes.push(
    time(() =>
      findRepairs(JAIPUR_PLAN, JAIPUR_PRIVATE, {
        scenario: [{ type: 'day.delay', dayId: 'sunday', minutes: d }],
      }),
    ),
  );

const stressMs = time(() =>
  runStress(JAIPUR_PLAN, JAIPUR_PRIVATE, {
    seed: 7,
    runs: 1000,
    shocks: defaultShocks(JAIPUR_PLAN),
    repair: false,
  }),
);
const stressLargeMs = time(() =>
  runStress(plan, priv, { seed: 7, runs: 1000, shocks: defaultShocks(plan), repair: false }),
);

const report = {
  measuredAt: new Date().toISOString(),
  machine: {
    cpu: os.cpus()[0]?.model.trim(),
    cores: os.cpus().length,
    memoryGb: Math.round(os.totalmem() / 2 ** 30),
    platform: `${os.platform()} ${os.release()}`,
    node: process.version,
  },
  fixture: {
    days: plan.days.length,
    travelers: plan.travelers.length,
    events: plan.events.length,
    charges: plan.charges.length,
  },
  editEvaluateMs: { ...stats(editTimes), target_p95: 250 },
  playbackIndexMs: +indexMs.toFixed(2),
  seekMs: { ...stats(seekTimes), target_p95: 100 },
  repairSearchJaipurMs: stats(repairTimes),
  stress1000RunsMs: { jaipur: Math.round(stressMs), large: Math.round(stressLargeMs) },
};
console.log(JSON.stringify(report, null, 2));
