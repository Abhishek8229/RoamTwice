'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Square } from 'lucide-react';
import { useState } from 'react';
import { RULES, type Perturbation, type RuleId } from '@roamtwice/domain';
import { defaultShocks, drawPerturbations, type StressSummary } from '@roamtwice/simulation';
import { Badge, Button, ErrorNote } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api } from '@/lib/api';
import { inr } from '@/lib/format';
import { canEdit, type BranchHead } from '@/lib/trip';

interface Run {
  id: string;
  revisionId: string;
  config: { seed: number; runs: number; repair: boolean; preset: string };
  status: string;
  progress: number;
  summary: (StressSummary & { computeMs?: number }) | null;
  error: string | null;
  createdAt: string;
}

/** F09: seeded stress tests on the server, linked to the frozen revision, with one-click failure replay. */
export function StressPanel({
  tripId,
  head,
  branchId,
  onReplay,
}: {
  tripId: string;
  head: BranchHead;
  branchId: string;
  onReplay: (s: Perturbation[]) => void;
}) {
  const qc = useQueryClient();
  const [seed, setSeed] = useState(42);
  const [runs, setRuns] = useState(1000);
  const [preset, setPreset] = useState<'default' | 'late-start-90' | 'none'>('default');
  const [repair, setRepair] = useState(false);
  const list = useQuery({
    queryKey: ['stress', tripId],
    queryFn: () => api<{ items: Run[] }>(`/api/v1/trips/${tripId}/stress`),
    refetchInterval: (q) =>
      q.state.data?.items.some((r) => r.status === 'queued' || r.status === 'running')
        ? 1000
        : false,
  });
  const start = useMutation({
    mutationFn: () =>
      api<{ runId: string }>(`/api/v1/trips/${tripId}/branches/${branchId}/stress`, {
        method: 'POST',
        json: { seed, runs, preset, repair, baseRevision: head.revision.number },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['stress', tripId] }),
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  const cancel = (id: string) =>
    api(`/api/v1/trips/${tripId}/stress/${id}/cancel`, { method: 'POST' }).then(() =>
      qc.invalidateQueries({ queryKey: ['stress', tripId] }),
    );
  const latest = list.data?.items[0];
  const s = latest?.summary;
  const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : '—');

  return (
    <div className="space-y-4 text-sm">
      <p className="text-xs text-ink-400">
        Runs many hypothetical versions of this revision with explicit assumptions. Results are
        outcomes of these scenarios, not calibrated probabilities.
      </p>
      {canEdit(head.me.role) && (
        <form
          className="grid grid-cols-2 gap-2 rounded-2xl bg-white/5 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            start.mutate();
          }}
        >
          <label className="text-xs text-ink-300">
            Runs
            <input
              type="number"
              min={10}
              max={5000}
              value={runs}
              onChange={(e) => setRuns(Number(e.target.value))}
              className="mt-1 h-10 w-full rounded-xl bg-ink-800 px-3"
            />
          </label>
          <label className="text-xs text-ink-300">
            Seed
            <input
              type="number"
              min={0}
              value={seed}
              onChange={(e) => setSeed(Number(e.target.value))}
              className="mt-1 h-10 w-full rounded-xl bg-ink-800 px-3"
            />
          </label>
          <label className="col-span-2 text-xs text-ink-300">
            Assumptions
            <select
              value={preset}
              onChange={(e) => setPreset(e.target.value as typeof preset)}
              className="mt-1 h-10 w-full rounded-xl bg-ink-800 px-3"
            >
              <option value="default">
                Default: late starts, traffic, rain, small closures, price drift
              </option>
              <option value="late-start-90">Last day always starts 90 min late</option>
              <option value="none">No shocks (baseline check)</option>
            </select>
          </label>
          <label className="col-span-2 flex items-center gap-2 text-xs text-ink-300">
            <input type="checkbox" checked={repair} onChange={(e) => setRepair(e.target.checked)} />{' '}
            Try the smallest repair in each failing run
          </label>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            className="col-span-2"
            busy={start.isPending}
            icon={<Activity className="size-4" />}
          >
            Run stress test on revision {head.revision.number}
          </Button>
        </form>
      )}
      {preset === 'default' && (
        <details className="text-xs text-ink-300">
          <summary className="cursor-pointer">Assumptions used</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {defaultShocks(head.document)
              .slice(0, 12)
              .map((x) => (
                <li key={x.id}>
                  {x.id}: {Math.round(x.probability * 100)}% · {x.source}
                </li>
              ))}
          </ul>
        </details>
      )}
      {list.error && <ErrorNote error={list.error} onRetry={() => list.refetch()} />}
      {latest && (latest.status === 'queued' || latest.status === 'running') && (
        <div className="rounded-2xl bg-white/5 p-3" aria-live="polite">
          <div className="flex items-center justify-between">
            <span>{latest.status === 'queued' ? 'Queued…' : `Running ${latest.progress}%`}</span>
            <Button
              size="sm"
              variant="ghost"
              icon={<Square className="size-3.5" />}
              onClick={() => cancel(latest.id)}
            >
              Cancel
            </Button>
          </div>
          <div className="mt-2 h-2 rounded-pill bg-ink-700">
            <div
              className="h-2 rounded-pill bg-saffron transition-all"
              style={{ width: `${latest.progress}%` }}
            />
          </div>
        </div>
      )}
      {s && (
        <section className="space-y-3" aria-label="Stress test results">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={latest.status === 'completed' ? 'ok' : 'warn'}>{latest.status}</Badge>
            <span className="text-xs text-ink-400">
              {s.completed}/{s.requested} runs · seed {s.seed} · {s.modelVersion} ·{' '}
              {s.computeMs ? `${(s.computeMs / 1000).toFixed(1)} s` : ''}
              {latest.revisionId !== head.revision.id && ' · for an earlier revision'}
            </span>
          </div>
          <table className="w-full">
            <caption className="sr-only">Outcome counts</caption>
            <tbody className="[&_td]:py-1">
              <tr>
                <td>Stayed within every budget</td>
                <td className="text-right font-mono">
                  {s.counts.withinBudget.yes}/{s.completed} (
                  {pct(s.counts.withinBudget.yes, s.completed)})
                  {s.counts.withinBudget.unknown
                    ? ` · ${s.counts.withinBudget.unknown} unknown`
                    : ''}
                </td>
              </tr>
              <tr>
                <td>Reached return transport with buffer</td>
                <td className="text-right font-mono">
                  {s.counts.returnWithBuffer.yes}/{s.completed} (
                  {pct(s.counts.returnWithBuffer.yes, s.completed)})
                </td>
              </tr>
              <tr>
                <td>Completed every planned stop</td>
                <td className="text-right font-mono">
                  {s.counts.completedStops}/{s.completed}
                </td>
              </tr>
              <tr>
                <td>Met all constraints</td>
                <td className="text-right font-mono">
                  {s.counts.allConstraints}/{s.completed}
                </td>
              </tr>
              {s.counts.repaired > 0 && (
                <tr>
                  <td>Rescued by a repair</td>
                  <td className="text-right font-mono">{s.counts.repaired}</td>
                </tr>
              )}
              <tr>
                <td>Extra cost per person (mean · p90 · max)</td>
                <td className="text-right font-mono">
                  {inr(s.extraCost.meanMinor)} · {inr(s.extraCost.p90)} · {inr(s.extraCost.max)}
                </td>
              </tr>
            </tbody>
          </table>
          <div>
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-400">
              Extra cost distribution
            </h4>
            <div
              className="flex h-20 items-end gap-1"
              role="img"
              aria-label="Histogram of extra cost per person; values listed in the table below"
            >
              {s.histogram.map((h) => (
                <div
                  key={h.fromMinor}
                  className="flex-1 rounded-t bg-saffron/70"
                  style={{
                    height: `${(h.count / Math.max(...s.histogram.map((x) => x.count))) * 100}%`,
                  }}
                  title={`${inr(h.fromMinor)}–${inr(h.toMinor)}: ${h.count}`}
                />
              ))}
            </div>
            <details className="mt-1 text-xs text-ink-400">
              <summary className="cursor-pointer">Histogram as a table</summary>
              <table className="mt-1 w-full">
                <tbody>
                  {s.histogram.map((h) => (
                    <tr key={h.fromMinor}>
                      <td>
                        {inr(h.fromMinor)} – {inr(h.toMinor)}
                      </td>
                      <td className="text-right">{h.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          </div>
          {s.causes.length > 0 && (
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-400">
                Leading causes
              </h4>
              <ul className="space-y-0.5">
                {s.causes.slice(0, 5).map((c) => (
                  <li key={c.ruleId} className="flex justify-between">
                    <span>{RULES[c.ruleId as RuleId]?.title ?? c.ruleId}</span>
                    <span className="font-mono">{c.count}</span>
                  </li>
                ))}
              </ul>
              {s.fragileDay && (
                <p className="mt-1 text-xs text-ink-300">
                  Most fragile day:{' '}
                  {head.document.days.find((d) => d.id === s.fragileDay!.dayId)?.label} (
                  {s.fragileDay.failures} failing runs)
                </p>
              )}
            </div>
          )}
          {s.exampleFailure !== null && latest.config.preset !== 'none' && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                const shocks =
                  latest.config.preset === 'late-start-90'
                    ? [
                        {
                          id: 'late-start-90',
                          kind: 'day_delay' as const,
                          dayId: head.document.days.at(-1)!.id,
                          probability: 1,
                          minutes: { type: 'fixed' as const, value: 90 },
                          source: 'preset',
                        },
                      ]
                    : defaultShocks(head.document);
                const { perturbations } = drawPerturbations(
                  head.document,
                  { seed: latest.config.seed, shocks },
                  s.exampleFailure!,
                );
                onReplay(perturbations);
                toast(
                  `Replaying failing run #${s.exampleFailure} in What if (your plan is unchanged).`,
                  'info',
                );
              }}
            >
              Replay an example failure
            </Button>
          )}
        </section>
      )}
    </div>
  );
}
