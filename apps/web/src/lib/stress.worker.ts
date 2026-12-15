/// <reference lib="webworker" />
import type { PlanDocument } from '@roamtwice/domain';
import { runStress, type StressSummary } from '@roamtwice/simulation';
import { PREVIEW_MAX_RUNS, shocksFor, type StressPreset } from './stress-presets';

/**
 * Small stress previews (F09) run here, off the main thread, so playback stays smooth. Larger
 * runs go to the server worker. The browser has no private budgets, so budget outcomes are
 * reported as unknown rather than guessed.
 */
export interface StressPreviewRequest {
  readonly doc: PlanDocument;
  readonly seed: number;
  readonly runs: number;
  readonly preset: StressPreset;
  readonly repair: boolean;
}
export type StressPreviewMessage =
  | { readonly type: 'progress'; readonly done: number; readonly total: number }
  | { readonly type: 'done'; readonly summary: StressSummary; readonly ms: number }
  | { readonly type: 'error'; readonly message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = (e: MessageEvent<StressPreviewRequest>) => {
  const { doc, seed, runs, preset, repair } = e.data;
  const started = performance.now();
  try {
    const { summary } = runStress(
      doc,
      { budgets: {} },
      { seed, runs: Math.min(runs, PREVIEW_MAX_RUNS), shocks: shocksFor(doc, preset), repair },
      {
        progressEvery: 25,
        onProgress: (done, total) => ctx.postMessage({ type: 'progress', done, total }),
      },
    );
    ctx.postMessage({ type: 'done', summary, ms: Math.round(performance.now() - started) });
  } catch (err) {
    ctx.postMessage({ type: 'error', message: (err as Error).message });
  }
};
