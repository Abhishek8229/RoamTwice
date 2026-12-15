'use client';

import clsx from 'clsx';
import { useEffect, useMemo, useRef } from 'react';
import type { EngineResult, PlanDocument, ScheduledEvent } from '@roamtwice/domain';
import { clock as fmtClock, dateLabel } from '@/lib/format';
import type { ClockStore } from '@/lib/playback/clock';

interface Props {
  plan: PlanDocument;
  result: EngineResult;
  clock: ClockStore;
  selectedEventId: string | null;
  riskEventIds: readonly string[];
  onSelect: (eventId: string) => void;
  /** Range shown; defaults to the trip span. */
  focusDayId?: string | null;
  /** Other members' timeline cursors (their playhead and selected stop). */
  peers?: readonly {
    id: string;
    name: string;
    color: string;
    t?: number;
    selection?: string | null;
  }[];
}

const KIND_COLOR: Record<string, string> = {
  transit: 'bg-sky/70',
  transfer: 'bg-sky/70',
  // Violet, not ember: warm reds are reserved for conflicts so a missed train stands out.
  activity: 'bg-violet/85',
  meal: 'bg-saffron/85',
  meet: 'bg-mint/85',
  checkin: 'bg-mint/70',
  rest: 'bg-ink-600/80',
  arrive: 'bg-white/70',
  wait: 'bg-ink-600',
};

/**
 * Lanes per traveler with events positioned by time. Blocks animate (transform/width) when a
 * scenario shifts them — the signature "arrival block slides later, buffer shrinks" response.
 * Fully operable with the keyboard on the scrubber.
 */
export function Timeline({
  plan,
  result,
  clock,
  selectedEventId,
  riskEventIds,
  onSelect,
  focusDayId,
  peers = [],
}: Props) {
  const head = useRef<HTMLDivElement>(null);
  const scrub = useRef<HTMLDivElement>(null);
  const day = focusDayId ? plan.days.find((d) => d.id === focusDayId) : null;
  const [start, end] = useMemo(() => {
    if (day) {
      const ds = result.dayStarts[day.id]!;
      const evs = result.events.filter((e) => e.dayId === day.id && e.status !== 'cancelled');
      const s = Math.min(ds, ...evs.map((e) => e.start));
      const en = Math.max(
        ...evs.map((e) => (e.kind === 'rest' ? e.start + 3600e3 : e.end)),
        s + 3600e3,
      );
      return [s - 30 * 60e3, en + 30 * 60e3];
    }
    return [result.tripStart, Math.max(result.tripEnd, result.tripStart + 3600e3)];
  }, [day, result]);
  const span = end - start;
  const pct = (t: number) => ((t - start) / span) * 100;
  const risk = new Set(riskEventIds);

  useEffect(() => {
    const update = () => {
      const t = clock.getState().t;
      if (head.current)
        head.current.style.transform = `translateX(${Math.max(0, Math.min(100, pct(t)))}cqw)`;
      if (scrub.current) {
        scrub.current.setAttribute('aria-valuenow', String(Math.round(t / 60000)));
        scrub.current.setAttribute(
          'aria-valuetext',
          `${dateLabel(t, plan.zone)} ${fmtClock(t, plan.zone)}`,
        );
      }
    };
    update();
    return clock.subscribe(update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clock, start, end, plan.zone]);

  const lanes = plan.travelers.filter((t) => !result.withdrawn.includes(t.id));
  const visible = (e: ScheduledEvent) =>
    e.status !== 'cancelled' && e.status !== 'skipped' && e.end >= start && e.start <= end;

  const seekFromPointer = (clientX: number) => {
    const el = scrub.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    clock.getState().seek(start + ((clientX - r.left) / r.width) * span);
  };

  const onKey = (e: React.KeyboardEvent) => {
    const s = clock.getState();
    const step = e.shiftKey ? 60 * 60e3 : 5 * 60e3;
    const map: Record<string, () => void> = {
      ArrowRight: () => s.seek(s.t + step),
      ArrowLeft: () => s.seek(s.t - step),
      PageUp: () => s.seek(s.t + 3 * 3600e3),
      PageDown: () => s.seek(s.t - 3 * 3600e3),
      Home: () => s.seek(start),
      End: () => s.seek(end),
      ' ': () => s.toggle(),
    };
    const f = map[e.key];
    if (f) {
      e.preventDefault();
      f();
    }
  };

  // Hour ticks
  const ticks: number[] = [];
  const hour = 3600e3;
  const every = span > 30 * hour ? 6 * hour : span > 12 * hour ? 2 * hour : hour;
  for (let t = Math.ceil(start / every) * every; t <= end; t += every) ticks.push(t);

  // Buffer before fixed departures (visualised as a gap block that shrinks when time runs out).
  const buffers = result.events.filter((e) => e.fixed && e.slackMin !== undefined && visible(e));

  return (
    <div className="select-none" style={{ containerType: 'inline-size' }}>
      <div
        ref={scrub}
        role="slider"
        tabIndex={0}
        aria-label="Trip time. Arrow keys move 5 minutes, Shift+arrow 1 hour, Space plays or pauses."
        aria-valuemin={Math.round(start / 60000)}
        aria-valuemax={Math.round(end / 60000)}
        onKeyDown={onKey}
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          seekFromPointer(e.clientX);
        }}
        onPointerMove={(e) => e.buttons === 1 && seekFromPointer(e.clientX)}
        className="relative h-7 cursor-ew-resize rounded-lg bg-ink-800"
      >
        {ticks.map((t) => (
          <span
            key={t}
            className="absolute top-0 h-full border-l border-white/10 pl-1 font-mono text-[11px] leading-7 text-ink-300"
            style={{ left: `${pct(t)}%` }}
          >
            {fmtClock(t, plan.zone)}
          </span>
        ))}
        {plan.days.map((d) => {
          const t = result.dayStarts[d.id];
          if (t === undefined || t < start || t > end) return null;
          return (
            <span
              key={d.id}
              className="absolute -top-4 text-[10px] font-semibold uppercase tracking-wide text-saffron"
              style={{ left: `${pct(t)}%` }}
            >
              {d.label.split(' ')[0]}
            </span>
          );
        })}
      </div>
      <div className="relative mt-1 space-y-1">
        {lanes.map((tr) => (
          <div key={tr.id} className="relative h-7">
            <span
              className="absolute -left-0 top-0 z-10 flex h-7 items-center gap-1 rounded-r-md bg-ink-950/70 pr-1.5 text-xs font-semibold"
              style={{ color: tr.color }}
            >
              <span className="size-2 rounded-full" style={{ background: tr.color }} aria-hidden />
              {tr.name.split(' ')[0]}
            </span>
            {result.events
              .filter((e) => visible(e) && e.attendees.includes(tr.id))
              .map((e) => {
                const left = Math.max(0, pct(e.start));
                const width = Math.max(0.35, pct(Math.max(e.end, e.start + 60e3)) - left);
                const isRisk = risk.has(e.id) || e.status === 'missed' || e.status === 'closed';
                const watcher = peers.find((x) => x.selection === e.id);
                return (
                  <button
                    key={e.id}
                    type="button"
                    title={`${e.title} · ${fmtClock(e.start, plan.zone)}–${fmtClock(e.end, plan.zone)}`}
                    aria-label={`${tr.name}: ${e.title}, ${fmtClock(e.start, plan.zone)} to ${fmtClock(e.end, plan.zone)}${isRisk ? ', at risk' : ''}${watcher ? `, ${watcher.name} is looking at this` : ''}`}
                    onClick={() => {
                      onSelect(e.id);
                      clock.getState().seek(e.start);
                    }}
                    className={clsx(
                      'shift absolute top-0.5 h-6 overflow-hidden rounded-md text-left text-[11px] font-semibold text-ink-950',
                      KIND_COLOR[e.kind] ?? 'bg-white/60',
                      e.id === selectedEventId && 'ring-2 ring-white',
                      // Not colour alone: risk blocks are hatched and start with a warning mark.
                      isRisk &&
                        'pulse-risk !bg-risk text-white bg-[repeating-linear-gradient(135deg,rgba(255,255,255,.22)_0_3px,transparent_3px_7px)]',
                      e.uncertain &&
                        'bg-[repeating-linear-gradient(45deg,rgba(255,255,255,.35)_0_4px,transparent_4px_8px)]',
                    )}
                    style={{
                      left: 0,
                      width: `${width}%`,
                      transform: `translateX(${(left / Math.max(width, 0.0001)) * 100}%)`,
                      ...(watcher && e.id !== selectedEventId
                        ? { boxShadow: `0 0 0 2px ${watcher.color}` }
                        : {}),
                    }}
                  >
                    <span className="truncate px-1">
                      {isRisk && <span aria-hidden>! </span>}
                      {width > 4 ? e.title : ''}
                    </span>
                  </button>
                );
              })}
            {buffers
              .filter((e) => e.attendees.includes(tr.id) && (e.slackMin ?? 0) > 0)
              .map((e) => {
                const bufStart = e.start - (e.slackMin ?? 0) * 60e3;
                const left = Math.max(0, pct(bufStart));
                const width = Math.max(0.2, pct(e.start) - left);
                const ok =
                  (e.slackMin ?? 0) >=
                  (plan.events.find((x) => x.id === e.id)?.bufferBeforeMin ?? 0);
                return (
                  <span
                    key={`buf-${e.id}`}
                    aria-hidden
                    className={clsx(
                      'shift absolute top-2 h-3 rounded-sm border border-dashed',
                      ok ? 'border-mint/80 bg-mint/15' : 'border-risk bg-risk/25',
                    )}
                    style={{
                      left: 0,
                      width: `${width}%`,
                      transform: `translateX(${(left / Math.max(width, 0.0001)) * 100}%)`,
                    }}
                  />
                );
              })}
          </div>
        ))}
        {peers
          .filter((x) => x.t !== undefined && x.t >= start && x.t <= end)
          .map((x) => (
            <div
              key={x.id}
              className="peer-head pointer-events-none absolute -top-8 bottom-0 left-0 w-px"
              style={{
                background: x.color,
                transform: `translateX(${pct(x.t!)}cqw)`,
                opacity: 0.85,
              }}
              aria-hidden
            >
              <span
                className="absolute -top-1 left-1 whitespace-nowrap rounded px-1 text-[10px] font-bold text-ink-950"
                style={{ background: x.color }}
              >
                {x.name.split(' ')[0]}
              </span>
            </div>
          ))}
        <div
          ref={head}
          className="pointer-events-none absolute -top-8 bottom-0 left-0 w-0.5 bg-saffron shadow-[0_0_12px_rgba(255,193,69,0.9)]"
          aria-hidden
        />
      </div>
    </div>
  );
}
