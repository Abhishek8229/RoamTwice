'use client';

import clsx from 'clsx';
import {
  Lock,
  LockOpen,
  MapPin,
  TrainFront,
  Bus,
  Car,
  Footprints,
  Utensils,
  Coffee,
  BedDouble,
  Users,
  Flag,
} from 'lucide-react';
import type { EngineResult, PlanDocument, ScheduledEvent } from '@roamtwice/domain';
import { EvidenceChip } from '@/components/ui/primitives';
import { clock, dur } from '@/lib/format';

const ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  train: TrainFront,
  bus: Bus,
  cab: Car,
  auto: Car,
  car: Car,
  walk: Footprints,
};

function iconFor(e: ScheduledEvent) {
  if (e.mode && ICON[e.mode]) return ICON[e.mode]!;
  if (e.kind === 'meal') return Utensils;
  if (e.kind === 'rest') return BedDouble;
  if (e.kind === 'meet') return Users;
  if (e.kind === 'arrive') return Flag;
  if (e.title.toLowerCase().includes('café') || e.title.toLowerCase().includes('cafe'))
    return Coffee;
  return MapPin;
}

interface Props {
  plan: PlanDocument;
  result: EngineResult;
  baseline?: EngineResult;
  selectedEventId: string | null;
  locks: readonly string[];
  onSelect: (id: string) => void;
  onToggleLock?: (id: string) => void;
  travelerFilter?: string | null;
  actions?: (e: ScheduledEvent) => React.ReactNode;
}

/** Accessible itinerary: the list alternative to the map, synchronised with selection. */
export function Itinerary({
  plan,
  result,
  baseline,
  selectedEventId,
  locks,
  onSelect,
  onToggleLock,
  travelerFilter,
  actions,
}: Props) {
  const byDay = plan.days.map((d) => ({
    day: d,
    events: result.events
      .filter(
        (e) =>
          e.dayId === d.id &&
          e.status !== 'cancelled' &&
          (!travelerFilter || e.attendees.includes(travelerFilter)),
      )
      .sort((a, b) => a.start - b.start || a.end - b.end),
  }));
  const issuesByEvent = new Map<string, string[]>();
  for (const i of result.issues)
    for (const id of i.eventIds)
      issuesByEvent.set(id, [...(issuesByEvent.get(id) ?? []), i.severity]);
  const planned = new Map(plan.events.map((e) => [e.id, e]));
  return (
    <div className="space-y-5">
      {byDay.map(({ day, events }) => (
        <section key={day.id} aria-labelledby={`day-${day.id}`}>
          <h3
            id={`day-${day.id}`}
            className="sticky top-0 z-10 mb-2 bg-ink-900/95 py-1 font-display text-sm font-semibold uppercase tracking-wider text-saffron backdrop-blur"
          >
            {day.label}
          </h3>
          <ol className="space-y-1.5">
            {events.map((e) => {
              const Icon = iconFor(e);
              const sev = issuesByEvent.get(e.id) ?? [];
              const hard = sev.includes('hard') || e.status === 'missed' || e.status === 'closed';
              const base = baseline?.events.find((x) => x.id === e.id);
              const shift =
                base && e.status === 'scheduled' ? Math.round((e.start - base.start) / 60000) : 0;
              const locked = locks.includes(e.id);
              const pe = planned.get(e.id);
              return (
                <li key={e.id}>
                  <div
                    className={clsx(
                      'group flex items-start gap-3 rounded-2xl border p-2.5 transition-colors',
                      e.id === selectedEventId
                        ? 'border-saffron/70 bg-saffron/10'
                        : 'border-white/5 bg-ink-800/60 hover:bg-ink-800',
                      e.status === 'skipped' && 'opacity-50',
                      hard && 'border-risk/60 bg-risk/10',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onSelect(e.id)}
                      className="flex flex-1 items-start gap-3 text-left"
                      aria-current={e.id === selectedEventId ? 'true' : undefined}
                    >
                      <span className="mt-0.5 font-mono text-xs text-ink-300 tabular-nums">
                        {clock(e.start, plan.zone)}
                        {shift !== 0 && (
                          <span
                            className={clsx(
                              'block text-[10px] font-semibold',
                              shift > 0 ? 'text-[#ffb3a8]' : 'text-[#7df0be]',
                            )}
                          >
                            {shift > 0 ? '+' : '−'}
                            {Math.abs(shift)}m
                          </span>
                        )}
                      </span>
                      <span
                        className={clsx(
                          'mt-0.5 grid size-7 shrink-0 place-items-center rounded-full',
                          hard ? 'bg-risk text-white' : 'bg-white/8 text-ink-100',
                        )}
                      >
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span
                          className={clsx(
                            'block truncate text-sm font-semibold',
                            e.status === 'skipped' && 'line-through',
                          )}
                        >
                          {e.title}
                        </span>
                        <span className="block text-xs text-ink-300">
                          {e.kind === 'rest'
                            ? 'Overnight'
                            : e.durationMin > 0
                              ? dur(e.durationMin)
                              : 'Arrival'}
                          {e.waitBeforeMin > 0 && ` · waits ${dur(e.waitBeforeMin)} to open`}
                          {e.fixed && e.slackMin !== undefined && ` · ${e.slackMin} min buffer`}
                          {e.status === 'missed' && ' · missed'}
                          {e.status === 'closed' && ' · closed'}
                          {e.status === 'skipped' && ' · skipped'}
                          {e.uncertain && ' · time uncertain'}
                        </span>
                      </span>
                    </button>
                    <span className="flex shrink-0 items-center gap-1">
                      {pe && <EvidenceChip provenance={pe.provenance} compact />}
                      {onToggleLock && (e.kind === 'activity' || e.kind === 'meal') && (
                        <button
                          type="button"
                          onClick={() => onToggleLock(e.id)}
                          aria-pressed={locked}
                          aria-label={
                            locked ? `Unlock ${e.title}` : `Protect ${e.title} from repairs`
                          }
                          className={clsx(
                            'grid size-9 place-items-center rounded-full transition-colors',
                            locked
                              ? 'bg-saffron text-ink-950'
                              : 'text-ink-400 hover:bg-white/10 hover:text-white',
                          )}
                        >
                          {locked ? <Lock className="size-4" /> : <LockOpen className="size-4" />}
                        </button>
                      )}
                      {actions?.(e)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </div>
  );
}
