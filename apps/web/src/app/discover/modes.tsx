'use client';

import Link from 'next/link';
import { CalendarClock, Dices, ListChecks, RotateCcw, Wallet, X } from 'lucide-react';
import type {
  BudgetFirstIntent,
  CandidateAssessment,
  Extracted,
  SurpriseOutcome,
} from '@roamtwice/domain';
import { Badge, Button, Card } from '@/components/ui/primitives';
import { dur, inr } from '@/lib/format';

const Z = 'Asia/Kolkata';

export interface DiscoveryWindow {
  start: number;
  end: number;
  startDate: string;
  endDate: string;
  minutes: number;
  span: string;
  assumptions: string[];
  anchor: string;
}

const when = (t: number) =>
  new Intl.DateTimeFormat('en-IN', {
    timeZone: Z,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(t));

/** F01 discovery limits: the budget and available time every result (and every surprise) must satisfy. */
export function LimitsCard({
  budgetFirst,
  budgetPerPersonMinor,
  budgetCovers,
  window,
  rules,
}: {
  budgetFirst: Extracted<BudgetFirstIntent> | null;
  budgetPerPersonMinor: number | null;
  budgetCovers: 'door_to_door' | 'local_only';
  window: DiscoveryWindow | null;
  rules: string[];
}) {
  return (
    <Card aria-labelledby="limits-title">
      <h2
        id="limits-title"
        className="mb-3 flex items-center gap-2 font-display text-lg font-semibold"
      >
        <ListChecks className="size-5 text-saffron" aria-hidden /> Rules every option must pass
      </h2>
      <div className="space-y-3 text-sm">
        {budgetPerPersonMinor !== null && (
          <div className="rounded-2xl bg-white/5 p-3">
            <p className="flex flex-wrap items-center gap-2 font-semibold">
              <Wallet className="size-4 text-saffron" aria-hidden />
              {budgetFirst ? 'Budget first' : 'Budget'}: {inr(budgetPerPersonMinor)} each
              <Badge tone="neutral">
                {budgetCovers === 'local_only' ? 'stay, food, activities' : 'door to door'}
              </Badge>
            </p>
            {budgetFirst && (
              <p className="mt-1 text-xs text-ink-400">
                From “{budgetFirst.span}”
                {budgetFirst.value.scope === 'total' &&
                  ` (a total of ${inr(budgetFirst.value.amountMinor)}, shared equally)`}
                {budgetFirst.value.scope === 'unstated' &&
                  ' (read as per person; say “total” if it is shared)'}
                . Only destinations whose known costs fit are ranked; missing fares mean “can’t
                confirm”, never “fits”.
              </p>
            )}
          </div>
        )}
        {window && (
          <div className="rounded-2xl bg-white/5 p-3">
            <p className="flex flex-wrap items-center gap-2 font-semibold">
              <CalendarClock className="size-4 text-saffron" aria-hidden />
              Free {when(window.start)} → {when(window.end)}
              <Badge tone="neutral">{dur(window.minutes)}</Badge>
            </p>
            <p className="mt-1 text-xs text-ink-400">
              From “{window.span}”. {window.anchor}
            </p>
            {window.assumptions.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-xs text-warn">
                {window.assumptions.map((x) => (
                  <li key={x}>Assumed: {x}</li>
                ))}
              </ul>
            )}
          </div>
        )}
        <ul className="space-y-1 text-ink-300">
          {rules.map((r) => (
            <li key={r}>• {r}</li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

/** Seeded surprise: picks only among destinations that pass every rule; the seed reproduces it. */
export function SurpriseCard({
  surprise,
  busy,
  nameOf,
  assessmentOf,
  planHref,
  onStart,
  onReroll,
  onClear,
}: {
  surprise: SurpriseOutcome | null;
  busy: boolean;
  nameOf: (id: string) => string;
  assessmentOf: (id: string) => CandidateAssessment | undefined;
  planHref: (id: string) => string | null;
  onStart: () => void;
  onReroll: (seed: number) => void;
  onClear: () => void;
}) {
  const pick = surprise?.pickId ? assessmentOf(surprise.pickId) : undefined;
  const href = surprise?.pickId ? planHref(surprise.pickId) : null;
  return (
    <Card aria-labelledby="surprise-title" className="border-saffron/30">
      <h2
        id="surprise-title"
        className="mb-2 flex items-center gap-2 font-display text-lg font-semibold"
      >
        <Dices className="size-5 text-saffron" aria-hidden /> Surprise me
      </h2>
      {!surprise && (
        <>
          <p className="text-sm text-ink-300">
            We pick one destination from those that pass every rule. The seed is shown, so the same
            request and seed always give the same pick.
          </p>
          <Button
            className="mt-3"
            variant="primary"
            size="sm"
            busy={busy}
            icon={<Dices className="size-4" aria-hidden />}
            onClick={onStart}
          >
            Surprise me
          </Button>
        </>
      )}
      <div aria-live="polite" className="text-sm">
        {surprise && pick && (
          <div className="space-y-2">
            <p className="font-display text-2xl font-semibold" data-testid="surprise-pick">
              {pick.name}
            </p>
            <p className="text-ink-200">{surprise.reason}</p>
            <ul className="space-y-1 text-ink-300">
              {pick.windowNote && <li>• {pick.windowNote}</li>}
              {pick.budgetNote && <li>• {pick.budgetNote}</li>}
              {pick.usableMin !== null && !pick.windowNote && (
                <li>• {dur(pick.usableMin)} there together</li>
              )}
              {pick.missing.length > 0 && (
                <li className="text-[#c9c2ff]">
                  • Unknown: {pick.missing.join(', ')} (no budget was set, so this does not block
                  it)
                </li>
              )}
            </ul>
            <p className="text-xs text-ink-400">
              Seed <span className="font-mono font-semibold text-ink-100">{surprise.seed}</span> ·
              chosen from {surprise.eligible.map(nameOf).join(', ')}
            </p>
          </div>
        )}
        {surprise && !pick && (
          <div className="space-y-2">
            <p className="font-semibold text-[#ffd0c9]">Nothing passes every rule</p>
            <p className="text-ink-300">{surprise.reason}</p>
            <ul className="space-y-2">
              {surprise.excluded.map((x) => (
                <li key={x.candidateId} className="rounded-xl bg-white/5 px-3 py-2">
                  <p className="font-semibold">{x.name}</p>
                  <p className="text-xs text-ink-300">{x.reason}</p>
                  {x.fix && <p className="text-xs text-saffron">{x.fix}</p>}
                </li>
              ))}
            </ul>
            <p className="text-xs text-ink-400">
              Seed <span className="font-mono font-semibold text-ink-100">{surprise.seed}</span>
            </p>
          </div>
        )}
      </div>
      {surprise && (
        <div className="mt-3 flex flex-wrap gap-2">
          {href && pick && (
            <Link
              href={href}
              className="tactile inline-flex h-9 items-center rounded-pill bg-ember px-4 text-sm font-semibold text-ink-950"
            >
              Plan {pick.name}
            </Link>
          )}
          {pick && (
            <Button
              size="sm"
              busy={busy}
              icon={<RotateCcw className="size-4" aria-hidden />}
              onClick={() => onReroll(surprise.nextSeed)}
              disabled={surprise.eligible.length < 2}
            >
              Re-roll
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            icon={<X className="size-4" aria-hidden />}
            onClick={onClear}
          >
            Clear surprise
          </Button>
        </div>
      )}
    </Card>
  );
}
