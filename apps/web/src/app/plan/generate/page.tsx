'use client';

import Link from 'next/link';
import { Suspense, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowLeft, Check, Footprints, MapPin, Route, Sparkles, TriangleAlert } from 'lucide-react';
import { evaluate, type PlanDocument } from '@roamtwice/domain';
import { AppShell, PageTitle } from '@/components/AppShell';
import { Badge, Button, Card, ErrorNote, Spinner } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, newId } from '@/lib/api';
import { useSession } from '@/lib/auth-client';
import { clock, dur } from '@/lib/format';

interface Alternative {
  style: 'balanced' | 'relaxed' | 'packed' | 'budget';
  label: string;
  metrics: {
    stops: number;
    experienceMin: number;
    walkMin: number;
    transfers: number;
    hardIssues: number;
    unknownPrices: number;
    hoursUnknown: number;
  };
  differences: string[];
  plan: PlanDocument;
  issues: { ruleId: string; message: string }[];
}
interface Generated {
  destination: { id: string; name: string };
  startDate: string;
  days: number;
  groupNote: string | null;
  attribution: string;
  alternatives: Alternative[];
}

const BLURB: Record<Alternative['style'], string> = {
  balanced: 'A steady mix of the highlights with time to eat and move between them.',
  relaxed: 'Later starts, fewer stops, longer visits and an afternoon break.',
  packed: 'Early starts and more stops, leaning to outdoors and viewpoints.',
  budget: 'Places that are usually free or cheap, autos and walking instead of cabs.',
};

/** F01: four validated alternatives built from real places; pick one to start a trip. */
function Generate() {
  const params = useSearchParams();
  const router = useRouter();
  const { data: session } = useSession();
  const body = useMemo(
    () => ({
      destinationId: params.get('dest') ?? '',
      group: params.get('group') === '1',
      ...(params.get('start') ? { startDate: params.get('start')! } : {}),
      ...(params.get('days') ? { days: Number(params.get('days')) } : {}),
      interests: (params.get('interests') ?? '').split(',').filter(Boolean),
    }),
    [params],
  );
  const q = useQuery({
    queryKey: ['generate', body],
    queryFn: () => api<Generated>('/api/v1/itineraries/generate', { method: 'POST', json: body }),
    enabled: !!body.destinationId,
    retry: false,
    staleTime: Infinity,
  });
  const [picked, setPicked] = useState<Alternative['style']>('balanced');
  const details = useRef<HTMLDivElement>(null);
  const pick = (style: Alternative['style']) => {
    setPicked(style);
    // On narrow screens the day-by-day view sits below the list; bring it into view.
    if (window.innerWidth < 1024)
      requestAnimationFrame(() =>
        details.current?.scrollIntoView({
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
          block: 'start',
        }),
      );
  };
  const choice = q.data?.alternatives.find((a) => a.style === picked) ?? q.data?.alternatives[0];
  const schedule = useMemo(
    () => (choice ? evaluate(choice.plan, { budgets: {} }) : null),
    [choice],
  );
  const save = useMutation({
    mutationFn: () =>
      api<{ tripId: string }>('/api/v1/trips', {
        method: 'POST',
        json: { source: 'document', document: choice!.plan },
        idempotencyKey: newId('trip'),
      }),
    onSuccess: (r) => router.push(`/trips/${r.tripId}`),
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  const here = `/plan/generate?${params.toString()}`;

  return (
    <>
      <Link
        href={params.get('back') ?? '/plan/new'}
        className="mb-3 inline-flex items-center gap-1.5 text-sm text-ink-300 hover:text-white"
      >
        <ArrowLeft className="size-4" /> Back
      </Link>
      <PageTitle
        kicker="Generated from real places"
        title={q.data ? `Ways to do ${q.data.destination.name}` : 'Building your options'}
      />
      {q.isLoading && <Spinner label="Choosing places, ordering days, checking every plan" />}
      {q.error && <ErrorNote error={q.error} onRetry={() => q.refetch()} />}
      {q.data && choice && schedule && (
        <div className="grid gap-5 lg:grid-cols-[1fr_1.15fr]">
          <div className="space-y-3">
            {q.data.groupNote && <p className="text-sm text-ink-300">{q.data.groupNote}</p>}
            <div role="radiogroup" aria-label="Plan alternatives" className="space-y-3">
              {q.data.alternatives.map((a) => (
                <button
                  key={a.style}
                  type="button"
                  role="radio"
                  aria-checked={a.style === choice.style}
                  onClick={() => pick(a.style)}
                  className={clsx(
                    'tactile block w-full rounded-card border p-4 text-left transition-colors',
                    a.style === choice.style
                      ? 'border-saffron bg-saffron/10'
                      : 'border-white/10 bg-white/[0.03] hover:border-white/25',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="font-display text-lg font-semibold">{a.label}</h2>
                    {a.metrics.hardIssues ? (
                      <Badge tone="risk">{a.metrics.hardIssues} conflict(s)</Badge>
                    ) : (
                      <Badge tone="ok">Checked: works</Badge>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-ink-300">{BLURB[a.style]}</p>
                  <dl className="mt-3 grid grid-cols-4 gap-2 text-xs">
                    <Metric
                      icon={<MapPin className="size-3.5" />}
                      label="Stops"
                      value={String(a.metrics.stops)}
                    />
                    <Metric label="At places" value={dur(a.metrics.experienceMin)} />
                    <Metric
                      icon={<Footprints className="size-3.5" />}
                      label="Walking"
                      value={dur(a.metrics.walkMin)}
                    />
                    <Metric
                      icon={<Route className="size-3.5" />}
                      label="Transfers"
                      value={String(a.metrics.transfers)}
                    />
                  </dl>
                  {a.differences.length > 0 && (
                    <p className="mt-2 text-xs text-ink-400">
                      vs balanced: {a.differences.join(' · ')}
                    </p>
                  )}
                </button>
              ))}
            </div>
            <p className="text-xs text-ink-400">
              Places, locations and opening hours: {q.data.attribution}. Visit lengths and travel
              times are RoamTwice estimates. Prices are left unknown until you add quotes (
              {choice.metrics.unknownPrices} to fill in); nothing is booked.
            </p>
          </div>

          <div ref={details} className="scroll-mt-4 lg:sticky lg:top-4 lg:self-start">
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-xl font-semibold">{choice.label}, day by day</h2>
                {session?.user ? (
                  <Button
                    variant="primary"
                    busy={save.isPending}
                    icon={<Check className="size-4" />}
                    onClick={() => save.mutate()}
                  >
                    Use this plan
                  </Button>
                ) : (
                  <Link
                    href={`/sign-in?next=${encodeURIComponent(here)}`}
                    className="tactile inline-flex h-11 items-center rounded-pill bg-ember px-5 font-semibold text-ink-950"
                  >
                    Sign in to use this plan
                  </Link>
                )}
              </div>
              {choice.issues.length > 0 && (
                <ul className="mt-3 space-y-1 text-sm text-warn">
                  {choice.issues.map((i) => (
                    <li key={i.message} className="flex gap-1.5">
                      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {i.message}
                    </li>
                  ))}
                </ul>
              )}
              <ol className="mt-4 space-y-4" aria-label="Itinerary preview">
                {choice.plan.days.map((d) => {
                  const evs = schedule.events
                    .filter((e) => e.dayId === d.id && e.kind !== 'transit')
                    .sort((x, y) => x.start - y.start);
                  return (
                    <li key={d.id}>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-saffron">
                        {d.label}
                      </h3>
                      {evs.length === 0 ? (
                        <p className="mt-1 text-sm text-ink-400">Travel day</p>
                      ) : (
                        <ul className="mt-1 space-y-1 text-sm">
                          {evs.map((e) => (
                            <li key={e.id} className="flex gap-3">
                              <span className="w-12 shrink-0 font-mono text-xs leading-5 text-ink-400">
                                {clock(e.start, choice.plan.zone)}
                              </span>
                              <span className={clsx(e.kind === 'meal' && 'text-ink-300')}>
                                {e.title}
                                {e.kind === 'activity' && (
                                  <span className="text-ink-400"> · {dur(e.durationMin)}</span>
                                )}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ol>
              <p className="mt-4 flex items-center gap-1.5 text-xs text-ink-400">
                <Sparkles className="size-3.5" /> After you choose, play it on the map, change
                anything, invite people and stress-test it in Trip Studio.
              </p>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}

function Metric({ icon, label, value }: { icon?: React.ReactNode; label: string; value: string }) {
  return (
    <div>
      <dt className="flex items-center gap-1 text-ink-400">
        {icon}
        {label}
      </dt>
      <dd className="font-semibold">{value}</dd>
    </div>
  );
}

export default function GeneratePage() {
  return (
    <AppShell wide>
      <Suspense>
        <Generate />
      </Suspense>
    </AppShell>
  );
}
