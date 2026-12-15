'use client';

import Link from 'next/link';
import { Suspense, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, Dices, HelpCircle, Lock, Sparkles } from 'lucide-react';
import { interpretPrompt, surpriseSeedFor, type Interpretation } from '@roamtwice/domain';
import { AppShell, Field, inputClass, PageTitle } from '@/components/AppShell';
import { Badge, Button, Card } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, newId } from '@/lib/api';
import { useSession } from '@/lib/auth-client';
import { dur, inr } from '@/lib/format';

const KIND_TONE = { hard: 'risk', soft: 'neutral', assumption: 'warn' } as const;
const KIND_LABEL = { hard: 'must', soft: 'prefer', assumption: 'assumed' } as const;

/** F01 intake: editable interpretation with source spans, the questions that change feasibility, and two ways forward. */
function Intake() {
  const params = useSearchParams();
  const router = useRouter();
  const { data: session } = useSession();
  const [prompt, setPrompt] = useState(params.get('prompt') ?? '');
  const parsed: Interpretation = useMemo(() => interpretPrompt(prompt), [prompt]);
  const status = useQuery({
    queryKey: ['intake-status'],
    queryFn: () =>
      api<{ model: { available: boolean; provider?: string } }>('/api/v1/intake/status'),
    enabled: !!session?.user,
    staleTime: 300_000,
  });
  const [refined, setRefined] = useState<{
    prompt: string;
    interpretation: Interpretation;
    note: string;
  } | null>(null);
  const refine = useMutation({
    mutationFn: () =>
      api<{
        interpretation: Interpretation;
        model: { used: boolean; reason?: string; accepted?: string[]; rejected?: unknown[] };
      }>('/api/v1/intake/interpret', { method: 'POST', json: { prompt } }),
    onSuccess: (r) =>
      setRefined({
        prompt,
        interpretation: r.interpretation,
        note: r.model.used
          ? `The model proposed ${r.model.accepted?.length ?? 0} addition(s) (marked AI) and ${r.model.rejected?.length ?? 0} were discarded because they were not in your words. Confirm before relying on them.`
          : r.model.reason === 'quota'
            ? 'Daily AI limit reached. Showing the parser’s reading; everything still works.'
            : 'The AI service did not answer. Showing the parser’s reading; everything still works.',
      }),
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  // A refinement applies only to the exact text it was made for.
  const interp: Interpretation =
    refined && refined.prompt === prompt ? refined.interpretation : parsed;
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [title, setTitle] = useState('');
  const [startDate, setStartDate] = useState('');
  const days = interp.durationDays?.value ?? 2;
  const coverage = useQuery({
    queryKey: ['itinerary-coverage'],
    queryFn: () =>
      api<{ destinations: { id: string; name: string; places: number }[] }>(
        '/api/v1/itineraries/coverage',
      ),
    staleTime: 3_600_000,
  });
  const covered = interp.destination
    ? coverage.data?.destinations.find(
        (d) => d.name.toLowerCase() === interp.destination!.value.toLowerCase(),
      )
    : undefined;
  const thisYear = new Date().getFullYear();
  const yearOptions = [String(thisYear), String(thisYear + 1)];
  const monthIndex = interp.month
    ? [
        'january',
        'february',
        'march',
        'april',
        'may',
        'june',
        'july',
        'august',
        'september',
        'october',
        'november',
        'december',
      ].indexOf(interp.month.value)
    : -1;
  // The chosen year and month bound the date picker; we still never pick the day.
  const monthRange =
    answers.year && monthIndex >= 0
      ? {
          min: `${answers.year}-${String(monthIndex + 1).padStart(2, '0')}-01`,
          max: new Date(Date.UTC(Number(answers.year), monthIndex + 1, 0))
            .toISOString()
            .slice(0, 10),
        }
      : undefined;
  const group = interp.origins.length > 1 || (interp.partySize?.value ?? 1) > 1;
  const solo = !group && (interp.origins[0]?.value.count ?? interp.partySize?.value ?? 1) === 1;
  // Budget-first, fixed-time and surprise requests go to discovery even for one traveler.
  const discovery = !!(interp.budgetFirst || interp.timeWindow || interp.surprise);
  const discoverHref = `/discover?${new URLSearchParams({
    prompt,
    ...(answers.deadline ? { returnBy: answers.deadline } : {}),
    ...(answers.avoid_hard ? { avoidHard: answers.avoid_hard === 'Hard rule' ? '1' : '0' } : {}),
    ...(answers.budget_scope
      ? {
          budgetCovers: answers.budget_scope.startsWith('Everything')
            ? 'door_to_door'
            : 'local_only',
        }
      : {}),
  }).toString()}`;
  const create = useMutation({
    mutationFn: () =>
      api<{ tripId: string }>('/api/v1/trips', {
        method: 'POST',
        json: {
          source: 'blank',
          title: title || deriveTitle(interp),
          startDate,
          days,
          zone: 'Asia/Kolkata',
          currency: 'INR',
        },
        idempotencyKey: newId('trip'),
      }),
    onSuccess: (r) => router.push(`/trips/${r.tripId}`),
    onError: (e: Error) => toast(e.message, 'risk'),
  });

  const chips: {
    label: string;
    value: string;
    span: string;
    kind: 'hard' | 'soft' | 'assumption';
    origin?: 'parser' | 'model';
    /** Keep the value's own casing (times, phrases). */
    plain?: boolean;
  }[] = [
    ...(interp.partySize
      ? [
          {
            label: 'Group',
            value: `${interp.partySize.value} people`,
            span: interp.partySize.span,
            kind: interp.partySize.kind,
            origin: interp.partySize.origin,
          },
        ]
      : []),
    ...interp.origins.map((o) => ({
      label: 'From',
      value: `${o.value.city} × ${o.value.count}`,
      span: o.span,
      kind: o.kind,
      origin: o.origin,
    })),
    ...(interp.durationDays
      ? [
          {
            label: 'Length',
            value: `${interp.durationDays.value} days`,
            span: interp.durationDays.span,
            kind: interp.durationDays.kind,
            origin: interp.durationDays.origin,
          },
        ]
      : []),
    ...(interp.month
      ? [
          {
            label: 'When',
            value: interp.month.value.charAt(0).toUpperCase() + interp.month.value.slice(1),
            span: interp.month.span,
            kind: interp.month.kind,
            origin: interp.month.origin,
          },
        ]
      : []),
    ...(interp.budgetPerPerson
      ? [
          {
            label: 'Budget',
            value: `${inr(interp.budgetPerPerson.value.amountMinor)} each`,
            span: interp.budgetPerPerson.span,
            kind: interp.budgetPerPerson.kind,
            origin: interp.budgetPerPerson.origin,
          },
        ]
      : []),
    ...(interp.budgetFirst
      ? [
          {
            label: 'Budget first',
            value:
              interp.budgetFirst.value.scope === 'total'
                ? `${inr(interp.budgetFirst.value.amountMinor)} total, split per person`
                : 'rank by what fits',
            span: interp.budgetFirst.span,
            kind: interp.budgetFirst.kind,
            origin: interp.budgetFirst.origin,
            plain: true,
          },
        ]
      : []),
    ...(interp.timeWindow
      ? [
          {
            label: 'Free',
            value: `${weekTime(interp.timeWindow.value.start)} → ${weekTime(interp.timeWindow.value.end)} · ${dur(interp.timeWindow.value.minutes)}`,
            span: interp.timeWindow.span,
            kind: interp.timeWindow.kind,
            origin: interp.timeWindow.origin,
            plain: true,
          },
        ]
      : []),
    ...(interp.surprise
      ? [
          {
            label: 'Surprise',
            value: 'pick one for me',
            span: interp.surprise.span,
            kind: interp.surprise.kind,
            origin: interp.surprise.origin,
            plain: true,
          },
        ]
      : []),
    ...(interp.destination
      ? [
          {
            label: 'Destination',
            value: interp.destination.value,
            span: interp.destination.span,
            kind: interp.destination.kind,
            origin: interp.destination.origin,
          },
        ]
      : []),
    ...interp.interests.map((i) => ({
      label: 'Interest',
      value: i.value,
      span: i.span,
      kind: i.kind,
      origin: i.origin,
    })),
    ...interp.constraints.map((c) => ({
      label: c.value.type.replace(/_/g, ' '),
      value: c.value.detail,
      span: c.span,
      kind: c.kind,
      origin: c.origin,
    })),
  ];

  return (
    <>
      <PageTitle kicker="Plan a trip" title="Here’s what we understood" />
      <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
        <div className="space-y-5">
          <Card>
            <Field
              id="prompt"
              label="Your request"
              hint="Edit freely — the interpretation updates as you type. Nothing is sent to an AI model unless you choose Refine with AI."
            >
              <textarea
                id="prompt"
                rows={5}
                className={`${inputClass} h-auto py-3`}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                maxLength={2000}
              />
            </Field>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-xs text-ink-400">
                <Sparkles className="size-3.5" />
                {refined && refined.prompt === prompt
                  ? refined.note
                  : 'Deterministic parser (model-free). Values below are suggestions until you confirm them.'}
              </p>
              {status.data?.model.available && prompt.trim() && (
                <Button
                  size="sm"
                  variant="secondary"
                  busy={refine.isPending}
                  disabled={refined?.prompt === prompt}
                  onClick={() => refine.mutate()}
                >
                  Refine with AI
                </Button>
              )}
            </div>
            {session?.user && status.data && !status.data.model.available && (
              <p className="mt-1 text-xs text-ink-400">
                AI refinement is off on this server (no provider configured). Planning works fully
                without it.
              </p>
            )}
          </Card>
          <Card>
            <h2 className="mb-3 font-display text-lg font-semibold">Constraints and preferences</h2>
            {chips.length === 0 ? (
              <p className="text-sm text-ink-300">
                Mention who is going, from where, when, for how long and the budget.
              </p>
            ) : (
              <ul className="flex flex-wrap gap-2">
                {chips.map((c, i) => (
                  <li
                    key={i}
                    className="rounded-2xl border border-white/10 bg-white/5 px-3 py-2 text-sm"
                    title={`From: “${c.span}”`}
                  >
                    <span className="text-xs uppercase tracking-wide text-ink-400">{c.label}</span>
                    <span className={`mx-1.5 font-semibold ${c.plain ? '' : 'capitalize'}`}>
                      {c.value}
                    </span>
                    <Badge tone={KIND_TONE[c.kind]}>{KIND_LABEL[c.kind]}</Badge>
                    {c.origin === 'model' && <Badge tone="unknown">AI · confirm</Badge>}
                  </li>
                ))}
              </ul>
            )}
            {interp.unparsed && (
              <p className="mt-3 text-xs text-ink-400">
                Not used: “{interp.unparsed.slice(0, 200)}”
              </p>
            )}
            {!!interp.timeWindow?.value.assumptions.length && (
              <ul className="mt-3 space-y-0.5 text-xs text-warn" aria-label="Assumptions">
                {interp.timeWindow.value.assumptions.map((a) => (
                  <li key={a}>Assumed: {a}</li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <div className="space-y-5">
          {interp.questions.length > 0 && (
            <Card>
              <h2 className="mb-3 flex items-center gap-2 font-display text-lg font-semibold">
                <HelpCircle className="size-5 text-saffron" /> Questions that change the answer
              </h2>
              <ol className="space-y-3 text-sm">
                {interp.questions.map((q) => (
                  <li key={q.id} className="rounded-2xl bg-white/5 p-3">
                    <p className="font-semibold">{q.question}</p>
                    <p className="text-xs text-ink-400">{q.why}</p>
                    {q.id === 'dates' ? (
                      <label className="mt-2 block text-xs text-ink-300">
                        First day
                        <input
                          type="date"
                          className={`${inputClass} mt-1 h-10 text-sm`}
                          value={startDate}
                          min={monthRange?.min}
                          max={monthRange?.max}
                          onChange={(e) => setStartDate(e.target.value)}
                        />
                      </label>
                    ) : q.id === 'deadline' ? (
                      <label className="mt-2 block text-xs text-ink-300">
                        Latest arrival home
                        <input
                          type="time"
                          className={`${inputClass} mt-1 h-10 text-sm`}
                          value={answers.deadline ?? ''}
                          onChange={(e) => setAnswers({ ...answers, deadline: e.target.value })}
                        />
                      </label>
                    ) : q.id === 'year' ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {yearOptions.map((o) => (
                          <button
                            key={o}
                            type="button"
                            onClick={() => setAnswers({ ...answers, year: o })}
                            aria-pressed={answers.year === o}
                            className={`rounded-pill px-3 py-1 text-xs font-semibold ${answers.year === o ? 'bg-white text-ink-950' : 'bg-white/10'}`}
                          >
                            {o}
                          </button>
                        ))}
                      </div>
                    ) : q.options ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {q.options.map((o) => (
                          <button
                            key={o}
                            type="button"
                            onClick={() => setAnswers({ ...answers, [q.id]: o })}
                            aria-pressed={answers[q.id] === o}
                            className={`rounded-pill px-3 py-1 text-xs font-semibold ${answers[q.id] === o ? 'bg-white text-ink-950' : 'bg-white/10'}`}
                          >
                            {o}
                          </button>
                        ))}
                      </div>
                    ) : (
                      <input
                        aria-label={q.question}
                        className={`${inputClass} mt-2 h-10 text-sm`}
                        value={answers[q.id] ?? ''}
                        onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
                      />
                    )}
                  </li>
                ))}
              </ol>
            </Card>
          )}
          <Card>
            <h2 className="font-display text-lg font-semibold">Next step</h2>
            <div className="mt-3 space-y-3">
              {group || discovery ? (
                <Link
                  href={discoverHref}
                  className="tactile flex items-center justify-between rounded-2xl bg-ember p-3 font-semibold text-ink-950"
                >
                  {group
                    ? 'Compare destinations for the group'
                    : `Find where ${solo ? 'I' : 'we'} can go`}{' '}
                  <ArrowRight className="size-4" aria-hidden />
                </Link>
              ) : null}
              {(group || discovery) && (
                <Link
                  href={`${discoverHref}&surprise=${surpriseSeedFor(prompt)}`}
                  className="tactile flex items-center justify-between rounded-2xl border border-saffron/40 bg-saffron/10 p-3 font-semibold"
                >
                  <span>
                    Surprise me
                    <span className="block text-xs font-normal text-ink-300">
                      One pick from the options that pass every rule
                    </span>
                  </span>
                  <Dices className="size-4 text-saffron" aria-hidden />
                </Link>
              )}
              {covered && (
                <div className="space-y-2 rounded-2xl border border-saffron/40 bg-saffron/10 p-3">
                  <p className="text-sm font-semibold">
                    Generate {interp.destination!.value} plans from real places
                  </p>
                  <p className="text-xs text-ink-300">
                    Four checked alternatives ({days} days) built from {covered.places} places on
                    OpenStreetMap.
                  </p>
                  {startDate ? (
                    <Link
                      href={`/plan/generate?${new URLSearchParams({
                        dest: covered.id,
                        start: startDate,
                        days: String(days),
                        interests: interp.interests.map((i) => i.value).join(','),
                        back: `/plan/new?prompt=${encodeURIComponent(prompt)}`,
                      }).toString()}`}
                      className="tactile inline-flex h-10 items-center gap-1.5 rounded-pill bg-ember px-4 text-sm font-semibold text-ink-950"
                    >
                      <Sparkles className="size-4" /> Generate plans
                    </Link>
                  ) : (
                    <p className="text-xs text-warn">Pick the first day below to generate plans.</p>
                  )}
                </div>
              )}
              <form
                className="space-y-2 rounded-2xl bg-white/5 p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!session?.user)
                    return router.push(
                      `/sign-in?next=${encodeURIComponent(`/plan/new?prompt=${encodeURIComponent(prompt)}`)}`,
                    );
                  create.mutate();
                }}
              >
                <p className="text-sm font-semibold">I already know where — plan it myself</p>
                <input
                  aria-label="Trip name"
                  className={`${inputClass} h-10 text-sm`}
                  placeholder={deriveTitle(interp)}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
                <label className="block text-xs text-ink-300">
                  First day (we never guess dates)
                  <input
                    type="date"
                    className={`${inputClass} mt-1 h-10 text-sm`}
                    required
                    min={monthRange?.min}
                    max={monthRange?.max}
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                  />
                </label>
                <Button
                  type="submit"
                  variant="secondary"
                  size="sm"
                  busy={create.isPending}
                  icon={!session?.user ? <Lock className="size-3.5" /> : undefined}
                >
                  {session?.user ? `Create a ${days}-day plan` : 'Sign in to save a plan'}
                </Button>
              </form>
              <Link
                href="/play/jaipur"
                className="block text-center text-sm text-ink-300 underline-offset-4 hover:underline"
              >
                Or play the sample first
              </Link>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

function weekTime(w: { weekday: string; time: string }): string {
  return `${w.weekday.charAt(0).toUpperCase()}${w.weekday.slice(1, 3)} ${w.time}`;
}

function deriveTitle(i: Interpretation): string {
  if (i.destination) return `${i.destination.value} trip`;
  if (i.month) return `${i.month.value.charAt(0).toUpperCase()}${i.month.value.slice(1)} trip`;
  return 'New trip';
}

export default function NewPlanPage() {
  return (
    <AppShell wide>
      <Suspense>
        <Intake />
      </Suspense>
    </AppShell>
  );
}
