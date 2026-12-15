'use client';

import clsx from 'clsx';
import { Check, X } from 'lucide-react';
import { Button } from '@/components/ui/primitives';

export interface PrefSuggestion {
  id: string;
  field: string;
  value: unknown;
  previous?: unknown;
  reason: string;
  status?: string;
}

const LABELS: Record<string, { label: string; unit?: string }> = {
  pace: { label: 'Pace' },
  maxWalkMinPerDay: { label: 'Comfortable walking', unit: 'min/day' },
  restMinPerDay: { label: 'Daily slack', unit: 'min/day' },
  maxContinuousSittingMin: { label: 'Longest sitting stretch', unit: 'min' },
};

const show = (field: string, v: unknown) => {
  if (v === null || v === undefined || v === '') return 'not set';
  const unit = LABELS[field]?.unit;
  return unit ? `${String(v)} ${unit}` : String(v);
};

/** Learned preference proposals (F08). Each one is saved only when the traveler accepts it. */
export function PreferenceSuggestions({
  items,
  onDecide,
  busyId,
  light,
}: {
  items: PrefSuggestion[];
  onDecide: (id: string, decision: 'accept' | 'decline') => void;
  busyId?: string | null;
  light?: boolean;
}) {
  // Only undecided suggestions are shown; declined ones are kept server-side so they are not re-proposed.
  const pending = items.filter((s) => !s.status);
  if (!pending.length) return null;
  return (
    <ul className="space-y-2" aria-label="Suggested preference updates">
      {pending.map((s) => (
        <li
          key={s.id}
          className={clsx(
            'rounded-2xl p-3 text-sm',
            light ? 'border border-black/10 bg-paper' : 'bg-white/5',
          )}
        >
          <p className="font-semibold">
            {LABELS[s.field]?.label ?? s.field}: {show(s.field, s.previous)} →{' '}
            <span className={light ? 'text-ember-600' : 'text-saffron'}>
              {show(s.field, s.value)}
            </span>
          </p>
          <p className={clsx('mt-1', light ? 'text-ink-700' : 'text-ink-300')}>{s.reason}</p>
          <div className="mt-2 flex gap-2">
            <Button
              size="sm"
              variant="primary"
              busy={busyId === s.id}
              icon={<Check className="size-4" />}
              onClick={() => onDecide(s.id, 'accept')}
            >
              Save to profile
            </Button>
            <Button
              size="sm"
              variant={light ? 'light' : 'ghost'}
              icon={<X className="size-4" />}
              onClick={() => onDecide(s.id, 'decline')}
            >
              No thanks
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}
