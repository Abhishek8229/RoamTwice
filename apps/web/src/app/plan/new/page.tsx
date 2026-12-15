'use client';

import Link from 'next/link';
import { Suspense, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation } from '@tanstack/react-query';
import { ArrowRight, HelpCircle, Lock, Sparkles } from 'lucide-react';
import { interpretPrompt, type Interpretation } from '@roamtwice/domain';
import { AppShell, Field, inputClass, PageTitle } from '@/components/AppShell';
import { Badge, Button, Card } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, newId } from '@/lib/api';
import { useSession } from '@/lib/auth-client';
import { inr } from '@/lib/format';

const KIND_TONE = { hard: 'risk', soft: 'neutral', assumption: 'warn' } as const;
const KIND_LABEL = { hard: 'must', soft: 'prefer', assumption: 'assumed' } as const;

/** F01 intake: editable interpretation with source spans, the questions that change feasibility, and two ways forward. */
function Intake() {
  const params = useSearchParams();
  const router = useRouter();
  const { data: session } = useSession();
  const [prompt, setPrompt] = useState(params.get('prompt') ?? '');
  const interp: Interpretation = useMemo(() => interpretPrompt(prompt), [prompt]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [title, setTitle] = useState('');
  const [startDate, setStartDate] = useState('');
  const days = interp.durationDays?.value ?? 2;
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
  }[] = [
    ...(interp.partySize
      ? [
          {
            label: 'Group',
            value: `${interp.partySize.value} people`,
            span: interp.partySize.span,
            kind: interp.partySize.kind,
          },
        ]
      : []),
    ...interp.origins.map((o) => ({
      label: 'From',
      value: `${o.value.city} × ${o.value.count}`,
      span: o.span,
      kind: o.kind,
    })),
    ...(interp.durationDays
      ? [
          {
            label: 'Length',
            value: `${interp.durationDays.value} days`,
            span: interp.durationDays.span,
            kind: interp.durationDays.kind,
          },
        ]
      : []),
    ...(interp.month
      ? [
          {
            label: 'When',
            value: interp.month.value,
            span: interp.month.span,
            kind: interp.month.kind,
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
          },
        ]
      : []),
    ...interp.interests.map((i) => ({
      label: 'Interest',
      value: i.value,
      span: i.span,
      kind: i.kind,
    })),
    ...interp.constraints.map((c) => ({
      label: c.value.type.replace(/_/g, ' '),
      value: c.value.detail,
      span: c.span,
      kind: c.kind,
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
              hint="Edit freely — the interpretation updates as you type. Nothing is sent to an AI model in this mode."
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
            <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-400">
              <Sparkles className="size-3.5" /> Deterministic parser (model-free). Values below are
              suggestions until you confirm them.
            </p>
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
                    <span className="mx-1.5 font-semibold capitalize">{c.value}</span>
                    <Badge tone={KIND_TONE[c.kind]}>{KIND_LABEL[c.kind]}</Badge>
                  </li>
                ))}
              </ul>
            )}
            {interp.unparsed && (
              <p className="mt-3 text-xs text-ink-400">
                Not used: “{interp.unparsed.slice(0, 200)}”
              </p>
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
                    {q.options ? (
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
              {interp.origins.length > 1 || (interp.partySize?.value ?? 1) > 1 ? (
                <Link
                  href={`/discover?prompt=${encodeURIComponent(prompt)}`}
                  className="tactile flex items-center justify-between rounded-2xl bg-ember p-3 font-semibold text-ink-950"
                >
                  Compare destinations for the group <ArrowRight className="size-4" />
                </Link>
              ) : null}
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
