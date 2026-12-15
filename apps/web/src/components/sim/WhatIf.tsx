'use client';

import clsx from 'clsx';
import { useState } from 'react';
import {
  CloudRain,
  Clock,
  Hourglass,
  Plus,
  UserMinus,
  Wallet,
  Wrench,
  X,
  Ban,
  TrainFront,
} from 'lucide-react';
import type { EngineResult, Perturbation, PlanDocument } from '@roamtwice/domain';
import { Badge, Button, Slider, Switch } from '@/components/ui/primitives';
import { clock, inr, inrDelta } from '@/lib/format';
import { perturbationKey } from '@/lib/sandbox';

export interface CandidateView {
  readonly leverIds: readonly string[];
  readonly labels: readonly string[];
  readonly changes: number;
  readonly lostExperienceMin: number;
  readonly addedCostMinor: number;
  readonly result: EngineResult;
}

export interface RepairView {
  readonly status: 'not_needed' | 'repaired' | 'infeasible' | 'insufficient_data' | 'timed_out';
  readonly best: CandidateView | null;
  readonly alternative: CandidateView | null;
  readonly closest: CandidateView | null;
  readonly relaxations: readonly {
    kind: string;
    message: string;
    minutes?: number;
    ids?: readonly string[];
  }[];
  readonly evaluated: number;
  readonly excludedByLock: readonly { id: string; label: string }[];
  /** Server only: whether the search covered every combination, and who found the best repair. */
  readonly exhaustive?: boolean;
  readonly searchedBy?: 'engine' | 'ortools-cp-sat';
}

interface Props {
  plan: PlanDocument;
  scenario: readonly Perturbation[];
  disrupted: EngineResult;
  repair: RepairView | null;
  repairBusy?: boolean;
  previewing: 'best' | 'alternative' | null;
  onSet: (key: string, p: Perturbation | null) => void;
  onPreview: (which: 'best' | 'alternative' | null) => void;
  onApply: (which: 'best' | 'alternative') => void;
  applyLabel: string;
  canApply: boolean;
}

function describe(p: Perturbation, plan: PlanDocument): string {
  const ev = (id: string) => plan.events.find((e) => e.id === id)?.title ?? id;
  const tr = (id: string) => plan.travelers.find((t) => t.id === id)?.name ?? id;
  const day = (id: string) => plan.days.find((d) => d.id === id)?.label ?? id;
  switch (p.type) {
    case 'participant.withdraw':
      return `${tr(p.participantId)} cancels`;
    case 'day.delay':
      return `${day(p.dayId)} starts ${p.minutes} min late`;
    case 'event.delay':
      return `${ev(p.eventId)} runs ${p.minutes} min late`;
    case 'event.close':
      return `${ev(p.eventId)} is closed`;
    case 'weather.rain':
      return `Rain on ${day(p.dayId)}`;
    case 'budget.reduce':
      return `Budgets cut by ${inr(p.amountMinor)}`;
    case 'charge.unavailable':
      return `${plan.charges.find((c) => c.id === p.chargeId)?.title ?? 'Stay'} unavailable`;
    case 'charge.increase':
      return `${p.chargeId} costs ${p.pct}% more`;
    case 'transport.missed':
      return `${ev(p.eventId)} missed`;
    case 'experience.add':
      return `Add ${p.title} after ${ev(p.afterEventId)} (${p.durationMin} min)`;
  }
}

export function WhatIf({
  plan,
  scenario,
  disrupted,
  repair,
  repairBusy,
  previewing,
  onSet,
  onPreview,
  onApply,
  applyLabel,
  canApply,
}: Props) {
  const get = <T extends Perturbation['type']>(key: string) =>
    scenario.find((p) => perturbationKey(p) === key) as
      Extract<Perturbation, { type: T }> | undefined;
  const withdrawn = scenario.find((p) => p.type === 'participant.withdraw') as
    Extract<Perturbation, { type: 'participant.withdraw' }> | undefined;
  const lastDay = plan.days[plan.days.length - 1]!;
  // Waking late can happen on any day; the last day is the default because it ends at the train.
  const delayed = scenario.find((p) => p.type === 'day.delay') as
    Extract<Perturbation, { type: 'day.delay' }> | undefined;
  const [lateDayId, setLateDayId] = useState(delayed?.dayId ?? lastDay.id);
  const lateDay = plan.days.find((d) => d.id === lateDayId) ?? lastDay;
  const delay = get<'day.delay'>(`delay:${lateDay.id}`)?.minutes ?? 0;
  const stops = plan.events.filter((e) => e.kind === 'activity' || e.kind === 'meal');
  const longer = scenario.find(
    (p) => p.type === 'event.delay' && stops.some((s) => s.id === p.eventId),
  ) as Extract<Perturbation, { type: 'event.delay' }> | undefined;
  const [longerId, setLongerId] = useState(longer?.eventId ?? '');
  const added = get<'experience.add'>('add:experience');
  const [addAfter, setAddAfter] = useState(added?.afterEventId ?? stops[0]?.id ?? '');
  const [addTitle, setAddTitle] = useState(added?.title ?? '');
  const [addMin, setAddMin] = useState(added?.durationMin ?? 60);
  const fixedTransit = plan.events.filter((e) => e.fixedStart && e.kind === 'transit');
  const inbound = fixedTransit[0];
  const transitDelay = inbound ? (get<'event.delay'>(`edelay:${inbound.id}`)?.minutes ?? 0) : 0;
  const rainDay = plan.days.find((d) => get(`rain:${d.id}`));
  const budgetCut = get<'budget.reduce'>('budget:all')?.amountMinor ?? 0;
  const stay = plan.charges.find(
    (c) =>
      c.category === 'stay' &&
      !c.alternativeTo &&
      plan.charges.some((x) => x.alternativeTo === c.id),
  );
  const activities = plan.events.filter((e) => e.kind === 'activity');
  const closed = scenario.find((p) => p.type === 'event.close') as
    Extract<Perturbation, { type: 'event.close' }> | undefined;
  const returnLeg = fixedTransit[fixedTransit.length - 1];
  const hard = disrupted.issues.filter((i) => i.severity === 'hard');

  return (
    <div className="space-y-5">
      <fieldset className="space-y-3">
        <legend className="mb-1 font-display text-base font-semibold">Change one thing</legend>
        <div className="rounded-2xl bg-white/5 p-3">
          <label htmlFor="wf-withdraw" className="flex items-center gap-2 text-sm font-medium">
            <UserMinus className="size-4 text-ember" aria-hidden /> A friend cancels
          </label>
          <select
            id="wf-withdraw"
            className="mt-2 h-11 w-full rounded-xl border border-white/10 bg-ink-800 px-3 text-sm"
            value={withdrawn?.participantId ?? ''}
            onChange={(e) => {
              for (const t of plan.travelers) onSet(`withdraw:${t.id}`, null);
              if (e.target.value)
                onSet(`withdraw:${e.target.value}`, {
                  type: 'participant.withdraw',
                  participantId: e.target.value,
                });
            }}
          >
            <option value="">Nobody — everyone goes</option>
            {plan.travelers.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
        <div className="rounded-2xl bg-white/5 p-3">
          <div className="flex items-center justify-between gap-2 text-sm font-medium">
            <span className="flex items-center gap-2">
              <Clock className="size-4 text-saffron" aria-hidden /> Late start
            </span>
            {plan.days.length > 1 && (
              <select
                aria-label="Day that starts late"
                className="h-9 rounded-xl border border-white/10 bg-ink-800 px-2 text-xs"
                value={lateDay.id}
                onChange={(e) => {
                  for (const d of plan.days) onSet(`delay:${d.id}`, null);
                  setLateDayId(e.target.value);
                }}
              >
                {plan.days.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            )}
          </div>
          <Slider
            id="wf-delay"
            label={`${lateDay.label} starts late by`}
            min={0}
            max={180}
            step={15}
            value={delay}
            format={(v) => (v ? `${v} min` : 'on time')}
            onChange={(v) =>
              onSet(
                `delay:${lateDay.id}`,
                v ? { type: 'day.delay', dayId: lateDay.id, minutes: v } : null,
              )
            }
          />
          <p className="text-xs text-ink-400">Waking late, a slow breakfast, a late check-out.</p>
        </div>
        <div className="rounded-2xl bg-white/5 p-3">
          <label htmlFor="wf-longer" className="flex items-center gap-2 text-sm font-medium">
            <Hourglass className="size-4 text-saffron" aria-hidden /> A stop takes longer
          </label>
          <select
            id="wf-longer"
            className="mt-2 h-11 w-full rounded-xl border border-white/10 bg-ink-800 px-3 text-sm"
            value={longerId}
            onChange={(e) => {
              if (longerId) onSet(`edelay:${longerId}`, null);
              setLongerId(e.target.value);
            }}
          >
            <option value="">Every stop as planned</option>
            {stops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title}
              </option>
            ))}
          </select>
          {longerId && (
            <Slider
              id="wf-longer-min"
              label={`${stops.find((s) => s.id === longerId)?.title ?? 'Stop'} runs longer by`}
              min={0}
              max={180}
              step={15}
              value={longer?.eventId === longerId ? longer.minutes : 0}
              format={(v) => (v ? `${v} min` : 'as planned')}
              onChange={(v) =>
                onSet(
                  `edelay:${longerId}`,
                  v ? { type: 'event.delay', eventId: longerId, minutes: v } : null,
                )
              }
            />
          )}
        </div>
        <form
          className="grid gap-2 rounded-2xl bg-white/5 p-3"
          aria-label="Add an experience"
          onSubmit={(e) => {
            e.preventDefault();
            const title = addTitle.trim();
            if (!title || !addAfter) return;
            onSet('add:experience', {
              type: 'experience.add',
              afterEventId: addAfter,
              title: title.slice(0, 120),
              durationMin: addMin,
            });
          }}
        >
          <div className="flex items-center gap-2 text-sm font-medium">
            <Plus className="size-4 text-mint" aria-hidden /> Add an experience
          </div>
          <label className="text-xs text-ink-300">
            What
            <input
              className="mt-1 h-11 w-full rounded-xl border border-white/10 bg-ink-800 px-3 text-sm"
              value={addTitle}
              maxLength={120}
              placeholder="Lassi at Lassiwala"
              onChange={(e) => setAddTitle(e.target.value)}
            />
          </label>
          <label className="text-xs text-ink-300">
            After
            <select
              className="mt-1 h-11 w-full rounded-xl border border-white/10 bg-ink-800 px-3 text-sm"
              value={addAfter}
              onChange={(e) => setAddAfter(e.target.value)}
            >
              {stops.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
          </label>
          <Slider
            id="wf-add-min"
            label="For"
            min={15}
            max={240}
            step={15}
            value={addMin}
            format={(v) => `${v} min`}
            onChange={setAddMin}
          />
          <div className="flex gap-2">
            <Button type="submit" size="sm" variant="secondary" disabled={!addTitle.trim()}>
              Try it
            </Button>
            {added && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onSet('add:experience', null)}
              >
                Remove
              </Button>
            )}
          </div>
          <p className="text-xs text-ink-400">
            Only in this what-if: see what it pushes back before adding it to the plan.
          </p>
        </form>
        {inbound && (
          <div className="rounded-2xl bg-white/5 p-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              <TrainFront className="size-4 text-sky" aria-hidden /> Delayed {inbound.mode}
            </div>
            <Slider
              id="wf-train"
              label={`${inbound.title} arrives late by`}
              min={0}
              max={180}
              step={15}
              value={transitDelay}
              format={(v) => (v ? `${v} min` : 'on time')}
              onChange={(v) =>
                onSet(
                  `edelay:${inbound.id}`,
                  v ? { type: 'event.delay', eventId: inbound.id, minutes: v } : null,
                )
              }
            />
          </div>
        )}
        <div className="grid gap-2 rounded-2xl bg-white/5 p-3">
          <div className="flex items-center gap-2 text-sm font-medium">
            <CloudRain className="size-4 text-sky" aria-hidden /> Bad weather
          </div>
          <select
            aria-label="Rain on"
            className="h-11 w-full rounded-xl border border-white/10 bg-ink-800 px-3 text-sm"
            value={rainDay?.id ?? ''}
            onChange={(e) => {
              for (const d of plan.days) onSet(`rain:${d.id}`, null);
              if (e.target.value)
                onSet(`rain:${e.target.value}`, { type: 'weather.rain', dayId: e.target.value });
            }}
          >
            <option value="">Dry</option>
            {plan.days.map((d) => (
              <option key={d.id} value={d.id}>
                Rain on {d.label}
              </option>
            ))}
          </select>
          <p className="text-xs text-ink-400">
            Simulated rain (not a forecast): road legs take 20% longer and weather-sensitive stops
            close.
          </p>
        </div>
        <div className="rounded-2xl bg-white/5 p-3">
          <div className="flex items-center gap-2 text-sm font-medium">
            <Wallet className="size-4 text-mint" aria-hidden /> Smaller budget
          </div>
          <Slider
            id="wf-budget"
            label="Everyone's ceiling drops by"
            min={0}
            max={300000}
            step={25000}
            value={budgetCut}
            format={(v) => (v ? inr(v) : 'no change')}
            onChange={(v) =>
              onSet('budget:all', v ? { type: 'budget.reduce', amountMinor: v } : null)
            }
          />
        </div>
        {stay && (
          <div className="rounded-2xl bg-white/5 p-3">
            <Switch
              id="wf-stay"
              label="Accommodation becomes unavailable"
              description={stay.title}
              checked={!!get(`unavail:${stay.id}`)}
              onChange={(v) =>
                onSet(
                  `unavail:${stay.id}`,
                  v ? { type: 'charge.unavailable', chargeId: stay.id } : null,
                )
              }
            />
          </div>
        )}
        <div className="rounded-2xl bg-white/5 p-3">
          <label htmlFor="wf-close" className="flex items-center gap-2 text-sm font-medium">
            <Ban className="size-4 text-risk" aria-hidden /> Attraction closes
          </label>
          <select
            id="wf-close"
            className="mt-2 h-11 w-full rounded-xl border border-white/10 bg-ink-800 px-3 text-sm"
            value={closed?.eventId ?? ''}
            onChange={(e) => {
              for (const a of activities) onSet(`close:${a.id}`, null);
              if (e.target.value)
                onSet(`close:${e.target.value}`, { type: 'event.close', eventId: e.target.value });
            }}
          >
            <option value="">Everything open</option>
            {activities.map((a) => (
              <option key={a.id} value={a.id}>
                {a.title}
              </option>
            ))}
          </select>
        </div>
        {returnLeg && returnLeg !== inbound && (
          <div className="rounded-2xl bg-white/5 p-3">
            <Switch
              id="wf-miss"
              label="Miss the return transport"
              description={returnLeg.title}
              checked={!!get(`missed:${returnLeg.id}`)}
              onChange={(v) =>
                onSet(
                  `missed:${returnLeg.id}`,
                  v ? { type: 'transport.missed', eventId: returnLeg.id } : null,
                )
              }
            />
          </div>
        )}
      </fieldset>

      {scenario.length > 0 && (
        <div>
          <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-400">
            Active assumptions
          </h4>
          <ul className="flex flex-wrap gap-2">
            {scenario.map((p) => (
              <li key={perturbationKey(p)}>
                <button
                  className="tactile inline-flex items-center gap-1.5 rounded-pill bg-violet/20 px-3 py-1.5 text-xs font-semibold text-[#e2ccff]"
                  onClick={() => onSet(perturbationKey(p), null)}
                  aria-label={`Remove: ${describe(p, plan)}`}
                >
                  {describe(p, plan)} <X className="size-3" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <section aria-labelledby="repair-h" className="space-y-3">
        <h3 id="repair-h" className="flex items-center gap-2 font-display text-base font-semibold">
          <Wrench className="size-4 text-ember" aria-hidden /> Consequences and repairs
        </h3>
        {scenario.length === 0 ? (
          <p className="text-sm text-ink-300">Pick a disruption above to see what it breaks.</p>
        ) : (
          <div aria-live="polite" className="space-y-3">
            <div
              className={clsx(
                'rounded-2xl border p-3 text-sm',
                hard.length ? 'border-risk/50 bg-risk/10' : 'border-ok/40 bg-ok/10',
              )}
            >
              {hard.length ? (
                <>
                  <p className="font-semibold">
                    Without changes: {hard.length} hard conflict{hard.length > 1 ? 's' : ''}
                  </p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-ink-200">
                    {hard.slice(0, 4).map((i) => (
                      <li key={i.id}>{i.message}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="font-semibold text-[#9ff0d4]">
                  The plan still works under these assumptions.
                </p>
              )}
            </div>
            {repairBusy && <p className="text-sm text-ink-300">Searching repairs…</p>}
            {repair?.status === 'repaired' && (
              <div className="grid gap-2">
                {(['best', 'alternative'] as const).map((which) => {
                  const c = repair[which];
                  if (!c) return null;
                  const ids = c.result.participants;
                  const per = ids.length ? (c.result.travelers[ids[0]!]?.costMinor ?? 0) : 0;
                  const delta = ids.length
                    ? per - (disrupted.travelers[ids[0]!]?.costMinor ?? 0)
                    : 0;
                  const arrival = c.result.events.filter((e) => e.fixed).at(-1);
                  return (
                    <article
                      key={which}
                      className={clsx(
                        'rounded-2xl border p-3',
                        previewing === which
                          ? 'border-saffron bg-saffron/10'
                          : 'border-white/10 bg-ink-800/70',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <h4 className="font-semibold">
                          {which === 'best' ? 'Smallest fix' : 'Alternative'}
                        </h4>
                        <Badge tone={which === 'best' ? 'ok' : 'neutral'}>
                          {c.changes} change{c.changes > 1 ? 's' : ''}
                        </Badge>
                      </div>
                      <ul className="mt-2 space-y-1 text-sm">
                        {c.labels.map((l) => (
                          <li key={l} className="flex gap-2">
                            <span aria-hidden className="text-saffron">
                              →
                            </span>
                            {l}
                          </li>
                        ))}
                      </ul>
                      <dl className="mt-2 grid grid-cols-3 gap-2 text-xs">
                        <div className="rounded-lg bg-white/5 p-2">
                          <dt className="text-ink-400">Each pays</dt>
                          <dd className="font-mono text-sm">{inr(per)}</dd>
                          <dd
                            className={clsx(
                              'font-mono',
                              delta < 0
                                ? 'text-[#7df0be]'
                                : delta > 0
                                  ? 'text-[#ffb3a8]'
                                  : 'text-ink-400',
                            )}
                          >
                            {inrDelta(delta)}
                          </dd>
                        </div>
                        <div className="rounded-lg bg-white/5 p-2">
                          <dt className="text-ink-400">Lost time</dt>
                          <dd className="font-mono text-sm">{c.lostExperienceMin} min</dd>
                        </div>
                        <div className="rounded-lg bg-white/5 p-2">
                          <dt className="text-ink-400">Buffer</dt>
                          <dd className="font-mono text-sm">{arrival?.slackMin ?? '—'} min</dd>
                          {arrival && (
                            <dd className="font-mono text-ink-400">
                              at {clock(arrival.start - (arrival.slackMin ?? 0) * 60e3, plan.zone)}
                            </dd>
                          )}
                        </div>
                      </dl>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant={previewing === which ? 'light' : 'secondary'}
                          onClick={() => onPreview(previewing === which ? null : which)}
                          aria-pressed={previewing === which}
                        >
                          {previewing === which ? 'Hide preview' : 'Preview on map'}
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={!canApply}
                          onClick={() => onApply(which)}
                        >
                          {applyLabel}
                        </Button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
            {repair?.status === 'not_needed' && (
              <p className="text-sm text-ink-300">No repair needed.</p>
            )}
            {repair &&
              (repair.status === 'infeasible' ||
                repair.status === 'timed_out' ||
                repair.status === 'insufficient_data') && (
                <div className="rounded-2xl border border-risk/50 bg-risk/10 p-3 text-sm">
                  <p className="font-semibold">
                    {repair.status === 'timed_out'
                      ? 'Search stopped before finding a repair.'
                      : repair.status === 'insufficient_data'
                        ? 'Not enough information to repair this.'
                        : 'No permitted repair meets every hard requirement.'}
                  </p>
                  {repair.closest && (
                    <p className="mt-1 text-ink-200">
                      Best effort ({repair.closest.labels.join(', ') || 'no changes'}):{' '}
                      {(() => {
                        const f = repair.closest!.result.events.filter((e) => e.fixed).at(-1);
                        return f
                          ? `earliest arrival ${clock(f.start - (f.slackMin ?? 0) * 60e3, plan.zone)}`
                          : '';
                      })()}
                    </p>
                  )}
                  <ul className="mt-2 space-y-1">
                    {repair.relaxations.map((r, i) => (
                      <li key={i} className="flex gap-2">
                        <span aria-hidden>💡</span>
                        {r.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            {repair && repair.excludedByLock.length > 0 && (
              <p className="text-xs text-ink-400">
                Protected from changes:{' '}
                {repair.excludedByLock
                  .map((l) => l.label.replace(/^(Skip|Shorten) (the )?/, ''))
                  .join(', ')}
                .
              </p>
            )}
            {repair && (
              <p className="text-xs text-ink-400">
                {`Checked ${repair.evaluated} combinations` +
                  (repair.exhaustive === false
                    ? ' (large plans are searched by fewest changes first)'
                    : '') +
                  (repair.searchedBy === 'ortools-cp-sat'
                    ? '; the best repair came from the OR-Tools solver and was re-checked by the engine'
                    : '') +
                  '. Repairs never cancel bookings or touch protected stops.'}
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
