'use client';

import { useEffect, useRef, useState } from 'react';
import { Gauge, Square } from 'lucide-react';
import { RULES, type PlanDocument, type Perturbation, type RuleId } from '@roamtwice/domain';
import { drawPerturbations, type StressSummary } from '@roamtwice/simulation';
import { Button } from '@/components/ui/primitives';
import { inr } from '@/lib/format';
import { PREVIEW_MAX_RUNS, shocksFor, type StressPreset } from '@/lib/stress-presets';
import type { StressPreviewMessage, StressPreviewRequest } from '@/lib/stress.worker';

/**
 * F09 small preview in a browser Web Worker: no sign-in, no server, playback stays smooth.
 * Budgets are private and not in the browser, so budget outcomes are shown as unknown.
 */
export function StressPreview({
  plan,
  onReplay,
}: {
  plan: PlanDocument;
  onReplay?: (s: Perturbation[]) => void;
}) {
  const [seed, setSeed] = useState(42);
  const [runs, setRuns] = useState(200);
  const [preset, setPreset] = useState<StressPreset>('default');
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<{ summary: StressSummary; ms: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const worker = useRef<Worker | null>(null);
  useEffect(() => () => worker.current?.terminate(), []);

  const start = () => {
    worker.current?.terminate();
    const w = new Worker(new URL('../../lib/stress.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.current = w;
    setResult(null);
    setError(null);
    setProgress(0);
    w.onmessage = (e: MessageEvent<StressPreviewMessage>) => {
      const m = e.data;
      if (m.type === 'progress') setProgress(Math.round((m.done / m.total) * 100));
      else {
        if (m.type === 'done') setResult({ summary: m.summary, ms: m.ms });
        else setError(m.message);
        setProgress(null);
        w.terminate();
        worker.current = null;
      }
    };
    w.onerror = (e) => {
      setError(e.message || 'The preview could not run in this browser.');
      setProgress(null);
    };
    const req: StressPreviewRequest = { doc: plan, seed, runs, preset, repair: false };
    w.postMessage(req);
  };
  const cancel = () => {
    worker.current?.terminate();
    worker.current = null;
    setProgress(null);
  };

  const s = result?.summary;
  const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '-');
  return (
    <section className="space-y-3 text-sm" aria-label="Quick stress preview">
      <p className="text-xs text-ink-400">
        Runs up to {PREVIEW_MAX_RUNS} hypothetical versions of this plan in your browser. These are
        outcomes of the stated assumptions, not calibrated probabilities.
      </p>
      <form
        className="grid grid-cols-2 gap-2 rounded-2xl bg-white/5 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          start();
        }}
      >
        <label className="text-xs text-ink-300">
          Preview runs
          <input
            type="number"
            min={10}
            max={PREVIEW_MAX_RUNS}
            value={runs}
            onChange={(e) =>
              setRuns(Math.max(10, Math.min(PREVIEW_MAX_RUNS, Number(e.target.value) || 10)))
            }
            className="mt-1 h-10 w-full rounded-xl bg-ink-800 px-3"
          />
        </label>
        <label className="text-xs text-ink-300">
          Preview seed
          <input
            type="number"
            min={0}
            value={seed}
            onChange={(e) => setSeed(Number(e.target.value) || 0)}
            className="mt-1 h-10 w-full rounded-xl bg-ink-800 px-3"
          />
        </label>
        <label className="col-span-2 text-xs text-ink-300">
          Preview assumptions
          <select
            value={preset}
            onChange={(e) => setPreset(e.target.value as StressPreset)}
            className="mt-1 h-10 w-full rounded-xl bg-ink-800 px-3"
          >
            <option value="default">
              Default: late starts, traffic, rain, closures, price drift
            </option>
            <option value="late-start-90">Last day always starts 90 min late</option>
            <option value="none">No shocks (baseline check)</option>
          </select>
        </label>
        {progress === null ? (
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            className="col-span-2"
            icon={<Gauge className="size-4" />}
          >
            Preview in this browser
          </Button>
        ) : (
          <div className="col-span-2 flex items-center gap-3" aria-live="polite">
            <div className="h-2 flex-1 rounded-pill bg-ink-700">
              <div
                className="h-2 rounded-pill bg-saffron transition-all"
                style={{ width: `${progress}%` }}
              />
            </div>
            <span className="font-mono text-xs">{progress}%</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              icon={<Square className="size-3.5" />}
              onClick={cancel}
            >
              Stop
            </Button>
          </div>
        )}
      </form>
      {error && <p className="text-xs text-[#ffb3a8]">{error}</p>}
      {s && (
        <div className="space-y-2 rounded-2xl bg-white/5 p-3" aria-label="Preview results">
          <p className="text-xs text-ink-400">
            {s.completed} runs · seed {s.seed} · {(result!.ms / 1000).toFixed(1)} s in this browser
          </p>
          <table className="w-full">
            <caption className="sr-only">Preview outcome counts</caption>
            <tbody className="[&_td]:py-0.5">
              <tr>
                <td>Met all constraints</td>
                <td className="text-right font-mono">
                  {s.counts.allConstraints}/{s.completed} (
                  {pct(s.counts.allConstraints, s.completed)})
                </td>
              </tr>
              <tr>
                <td>Reached return transport with buffer</td>
                <td className="text-right font-mono">
                  {s.counts.returnWithBuffer.yes}/{s.completed}
                </td>
              </tr>
              <tr>
                <td>Completed every planned stop</td>
                <td className="text-right font-mono">
                  {s.counts.completedStops}/{s.completed}
                </td>
              </tr>
              <tr>
                <td>Stayed within budgets</td>
                <td className="text-right text-xs text-ink-400">
                  unknown here (budgets are private)
                </td>
              </tr>
              <tr>
                <td>Extra cost per person (mean · p90)</td>
                <td className="text-right font-mono">
                  {inr(s.extraCost.meanMinor)} · {inr(s.extraCost.p90)}
                </td>
              </tr>
            </tbody>
          </table>
          {s.causes.length > 0 && (
            <p className="text-xs text-ink-300">
              Leading cause: {RULES[s.causes[0]!.ruleId as RuleId]?.title ?? s.causes[0]!.ruleId} (
              {s.causes[0]!.count} runs)
            </p>
          )}
          {s.sensitivity[0] && (
            <p className="text-xs text-ink-300">
              Most sensitive to <span className="font-mono">{s.sensitivity[0].shockId}</span>:{' '}
              {pct(s.sensitivity[0].failedWhenFired, s.sensitivity[0].fired)} of runs broke when it
              happened, {pct(s.sensitivity[0].failedWhenNotFired, s.sensitivity[0].notFired)} when
              it did not.
            </p>
          )}
          {onReplay && s.exampleFailure !== null && preset !== 'none' && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                onReplay(
                  drawPerturbations(
                    plan,
                    { seed, shocks: shocksFor(plan, preset) },
                    s.exampleFailure!,
                  ).perturbations,
                )
              }
            >
              Replay an example failure
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
