'use client';

import Link from 'next/link';
import { Suspense, use, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, GitMerge, Pause, Play } from 'lucide-react';
import type { EngineResult, EntityChange, MergeConflict } from '@roamtwice/domain';
import { AppShell, PageTitle } from '@/components/AppShell';
import { Timeline } from '@/components/sim/Timeline';
import { Badge, Button, Card, ErrorNote, Spinner } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, newId } from '@/lib/api';
import { dur, inr, inrDelta } from '@/lib/format';
import { createClock } from '@/lib/playback/clock';
import { canEdit, useBranch, useTrip } from '@/lib/trip';

function metrics(r: EngineResult) {
  const ids = r.participants;
  const per = (f: (id: string) => number) =>
    ids.length ? Math.round(ids.reduce((a, id) => a + f(id), 0) / ids.length) : 0;
  return {
    cost: per((id) => r.travelers[id]?.costMinor ?? 0),
    experience: per((id) => r.travelers[id]?.experienceMin ?? 0),
    transit: per((id) => r.travelers[id]?.transitMin ?? 0),
    walk: per((id) => r.travelers[id]?.walkMin ?? 0),
    transfers: r.events.filter((e) => e.kind === 'transit' && e.status === 'scheduled').length,
    hard: r.issues.filter((i) => i.severity === 'hard').length,
    unknown: r.issues.filter((i) => i.severity === 'evidence').length,
    end: r.tripEnd,
  };
}

function Compare({ tripId }: { tripId: string }) {
  const params = useSearchParams();
  const trip = useTrip(tripId);
  const aId = params.get('a');
  const bId = params.get('b');
  const A = useBranch(tripId, aId);
  const B = useBranch(tripId, bId);
  const qc = useQueryClient();
  const [resolutions, setResolutions] = useState<Record<string, 'ours' | 'theirs' | 'base'>>({});
  const clock = useMemo(() => createClock(), []);
  const playing = clock((s) => s.playing);
  const diff = useQuery({
    queryKey: ['diff', A.data?.revision.id, B.data?.revision.id],
    queryFn: () =>
      api<{ changes: EntityChange[] }>(
        `/api/v1/trips/${tripId}/compare?a=${A.data!.revision.id}&b=${B.data!.revision.id}`,
      ),
    enabled: !!A.data && !!B.data,
  });
  const preview = useQuery({
    queryKey: ['merge-preview', A.data?.revision.id, B.data?.revision.id, resolutions],
    queryFn: () =>
      api<{ conflicts: MergeConflict[]; changes: EntityChange[]; evaluation: EngineResult }>(
        `/api/v1/trips/${tripId}/merge/preview`,
        { method: 'POST', json: { sourceBranchId: bId, targetBranchId: aId, resolutions } },
      ),
    enabled: !!A.data && !!B.data,
  });
  const merge = useMutation({
    mutationFn: () =>
      api(`/api/v1/trips/${tripId}/merge`, {
        method: 'POST',
        json: {
          sourceBranchId: bId,
          targetBranchId: aId,
          baseRevision: A.data!.revision.number,
          resolutions,
          requestId: newId('merge'),
        },
      }),
    onSuccess: () => {
      toast(
        `Merged “${B.data?.branch.name}” into “${A.data?.branch.name}”. Both histories are kept.`,
        'ok',
      );
      void qc.invalidateQueries({ queryKey: ['branch', tripId] });
      setResolutions({});
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });

  useEffect(() => {
    if (!A.data || !B.data) return;
    const s = Math.min(A.data.evaluation.tripStart, B.data.evaluation.tripStart);
    const e = Math.max(A.data.evaluation.tripEnd, B.data.evaluation.tripEnd);
    clock.getState().setRange(s, e, A.data.evaluation.dayStarts[A.data.document.days.at(-1)!.id]);
    clock.getState().setSpeed((e - s) / 60_000);
    let raf = 0;
    const loop = (now: number) => {
      clock.getState().tick(now);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [A.data, B.data, clock]);

  if (trip.isLoading || A.isLoading || B.isLoading) return <Spinner />;
  if (A.error || B.error) return <ErrorNote error={A.error ?? B.error} />;
  if (!A.data || !B.data || !trip.data) return null;
  const ma = metrics(A.data.evaluation);
  const mb = metrics(B.data.evaluation);
  const rows: [string, number, number, (v: number) => string, (d: number) => string][] = [
    ['Cost per person', ma.cost, mb.cost, (v) => inr(v), (d) => inrDelta(d)],
    [
      'Experience time per person',
      ma.experience,
      mb.experience,
      (v) => dur(v),
      (d) => `${d > 0 ? '+' : d < 0 ? '−' : '±'}${dur(Math.abs(d))}`,
    ],
    [
      'Travel time per person',
      ma.transit,
      mb.transit,
      (v) => dur(v),
      (d) => `${d > 0 ? '+' : d < 0 ? '−' : '±'}${dur(Math.abs(d))}`,
    ],
    [
      'Walking per person',
      ma.walk,
      mb.walk,
      (v) => dur(v),
      (d) => `${d > 0 ? '+' : d < 0 ? '−' : '±'}${dur(Math.abs(d))}`,
    ],
    ['Transfers', ma.transfers, mb.transfers, String, (d) => `${d > 0 ? '+' : ''}${d}`],
    ['Hard conflicts', ma.hard, mb.hard, String, (d) => `${d > 0 ? '+' : ''}${d}`],
    ['Unknowns', ma.unknown, mb.unknown, String, (d) => `${d > 0 ? '+' : ''}${d}`],
  ];
  const conflicts = preview.data?.conflicts ?? [];
  return (
    <>
      <Link
        href={`/trips/${tripId}?branch=${aId}`}
        className="mb-3 inline-flex items-center gap-1 text-sm text-ink-300 hover:text-white"
      >
        <ArrowLeft className="size-4" /> Back to Trip Studio
      </Link>
      <PageTitle kicker="Compare plans" title={`${A.data.branch.name} vs ${B.data.branch.name}`} />
      <Card>
        <table className="w-full text-sm">
          <caption className="sr-only">Plan comparison</caption>
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-ink-400">
              <th className="py-1">Measure</th>
              <th className="text-right">
                {A.data.branch.name} (r{A.data.revision.number})
              </th>
              <th className="text-right">
                {B.data.branch.name} (r{B.data.revision.number})
              </th>
              <th className="text-right">Difference</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, a, b, f, d]) => (
              <tr key={label} className="border-t border-white/5">
                <td className="py-1.5">{label}</td>
                <td className="text-right font-mono">{f(a)}</td>
                <td className="text-right font-mono">{f(b)}</td>
                <td className="text-right font-mono">{d(b - a)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {ma.end !== mb.end && (
          <p className="mt-2 text-xs text-ink-400">
            One plan ends {dur(Math.abs(Math.round((mb.end - ma.end) / 60000)))}{' '}
            {mb.end < ma.end ? 'sooner' : 'later'} than the other.
          </p>
        )}
      </Card>

      <Card className="mt-4">
        <div className="mb-3 flex items-center gap-2">
          <h2 className="font-display text-lg font-semibold">Side by side in time</h2>
          <Button
            size="sm"
            variant="primary"
            className="ml-auto"
            onClick={() => clock.getState().toggle()}
            icon={playing ? <Pause className="size-4" /> : <Play className="size-4" />}
          >
            {playing ? 'Pause' : 'Play both'}
          </Button>
        </div>
        {[A.data, B.data].map((h) => (
          <div key={h.branch.id} className="mb-6">
            <p className="mb-5 text-sm font-semibold">{h.branch.name}</p>
            <Timeline
              plan={h.document}
              result={h.evaluation}
              clock={clock}
              selectedEventId={null}
              riskEventIds={h.evaluation.issues
                .filter((i) => i.severity === 'hard')
                .flatMap((i) => i.eventIds)}
              onSelect={() => undefined}
              focusDayId={h.document.days.at(-1)!.id}
            />
          </div>
        ))}
        <p className="text-xs text-ink-400">
          Both timelines share one clock (same local time), so you can see where one plan runs
          later.
        </p>
      </Card>

      <Card className="mt-4">
        <h2 className="font-display text-lg font-semibold">What differs</h2>
        {diff.isLoading && <Spinner />}
        <ul className="mt-2 space-y-1 text-sm">
          {diff.data?.changes.map((c) => (
            <li key={`${c.collection}:${c.id}`}>
              <Badge
                tone={c.change === 'removed' ? 'risk' : c.change === 'added' ? 'ok' : 'neutral'}
              >
                {c.change}
              </Badge>{' '}
              {c.collection.slice(0, -1)} <span className="font-mono text-xs">{c.id}</span>
              {c.fields && <span className="text-ink-400"> · {c.fields.join(', ')}</span>}
            </li>
          ))}
          {diff.data?.changes.length === 0 && (
            <li className="text-ink-300">These plans are identical.</li>
          )}
        </ul>
      </Card>

      {canEdit(trip.data.me.role) && (
        <Card className="mt-4">
          <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
            <GitMerge className="size-5 text-saffron" /> Bring changes from “{B.data.branch.name}”
            into “{A.data.branch.name}”
          </h2>
          {preview.isLoading && <Spinner label="Checking for conflicts" />}
          {preview.error && <ErrorNote error={preview.error} />}
          {preview.data && (
            <>
              {conflicts.length === 0 ? (
                <p className="mt-2 text-sm text-[#9ff0d4]">
                  No conflicts. {preview.data.changes.length} change(s) will be applied and the
                  result revalidated.
                </p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {conflicts.map((c) => (
                    <li
                      key={c.id}
                      className="rounded-2xl border border-warn/40 bg-warn/10 p-3 text-sm"
                    >
                      <p className="font-semibold">{c.description}</p>
                      <fieldset className="mt-2 flex flex-wrap gap-2">
                        <legend className="sr-only">Resolution for {c.description}</legend>
                        {(['ours', 'theirs', 'base'] as const).map((r) => (
                          <label
                            key={r}
                            className={`cursor-pointer rounded-pill px-3 py-1 text-xs font-semibold ${resolutions[c.id] === r ? 'bg-white text-ink-950' : 'bg-white/10'}`}
                          >
                            <input
                              type="radio"
                              name={c.id}
                              className="sr-only"
                              checked={resolutions[c.id] === r}
                              onChange={() => setResolutions({ ...resolutions, [c.id]: r })}
                            />
                            {r === 'ours'
                              ? `Keep ${A.data!.branch.name}: ${fmt(c.ours)}`
                              : r === 'theirs'
                                ? `Take ${B.data!.branch.name}: ${fmt(c.theirs)}`
                                : `Original: ${fmt(c.base)}`}
                          </label>
                        ))}
                      </fieldset>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-3 text-sm text-ink-300">
                After merge:{' '}
                {preview.data.evaluation.issues.filter((i) => i.severity === 'hard').length} hard
                conflict(s), {inr(metrics(preview.data.evaluation).cost)} per person.
              </p>
              <Button
                className="mt-3"
                variant="primary"
                disabled={conflicts.length > 0}
                busy={merge.isPending}
                onClick={() => merge.mutate()}
              >
                {conflicts.length ? `Resolve ${conflicts.length} conflict(s) to merge` : 'Merge'}
              </Button>
            </>
          )}
        </Card>
      )}
    </>
  );
}

function fmt(v: unknown): string {
  if (v === null || v === undefined) return 'removed';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return String(o.title ?? o.name ?? JSON.stringify(v)).slice(0, 40);
  }
  return String(v);
}

export default function ComparePage({ params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = use(params);
  return (
    <AppShell wide>
      <Suspense>
        <Compare tripId={tripId} />
      </Suspense>
    </AppShell>
  );
}
