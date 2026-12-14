'use client';

import { useEffect, useState } from 'react';
import type { PlanDocument } from '@roamtwice/domain';
import { sceneAt, spentBy, type PlaybackIndex } from '@roamtwice/simulation';
import { clock as fmt, dateLabel, dur, inr, relativeMinutes } from '@/lib/format';
import type { ClockStore } from '@/lib/playback/clock';

/** Heads-up display: scene time, current activity, running spend, next constraint. Throttled to ~10 Hz. */
export function Hud({
  plan,
  index,
  clockStore,
  followId,
}: {
  plan: PlanDocument;
  index: PlaybackIndex;
  clockStore: ClockStore;
  followId: string | null;
}) {
  const [t, setT] = useState(() => clockStore.getState().t);
  useEffect(() => {
    let last = 0;
    return clockStore.subscribe((s) => {
      const now = performance.now();
      if (now - last > 100 || !s.playing) {
        last = now;
        setT(s.t);
      }
    });
  }, [clockStore]);
  const scene = sceneAt(plan, index, t);
  const focus =
    scene.travelers.find((x) => x.id === followId) ??
    scene.travelers.find((x) => !index.travelers.find((y) => y.id === x.id)?.withdrawn);
  const focusName = plan.travelers.find((x) => x.id === focus?.id)?.name;
  const spent = focus ? spentBy(index, focus.id, t) : 0;
  const elapsed = Math.max(0, Math.round((t - index.start) / 60000));
  const next = scene.nextFixed;
  return (
    <div
      className="glass flex flex-wrap items-stretch gap-x-5 gap-y-2 rounded-2xl px-4 py-2.5 text-sm shadow-float"
      aria-label="Simulation status"
    >
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">
          {dateLabel(t, plan.zone)}
        </p>
        <p className="font-mono text-2xl font-semibold leading-tight text-white tabular-nums">
          {fmt(t, plan.zone)}
        </p>
        <p className="text-[11px] text-ink-400">{dur(elapsed)} into the trip</p>
      </div>
      {focus && (
        <div className="hidden min-w-0 max-w-[14rem] sm:block">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">
            {followId ? `Following ${focusName}` : focusName}
          </p>
          <p className="truncate font-semibold text-white">{focus.title}</p>
          <p className="text-[11px] text-ink-400">
            {focus.moving
              ? `${Math.round(focus.progress * 100)}% of the way`
              : focus.status === 'missed'
                ? 'Missed — needs a repair'
                : 'At this stop'}
            {focus.estimate && focus.moving ? ' · approximate path' : ''}
          </p>
        </div>
      )}
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">
          Spent so far
        </p>
        <p className="font-mono text-lg font-semibold text-white tabular-nums">{inr(spent)}</p>
        <p className="text-[11px] text-ink-400">group {inr(scene.groupSpentMinor)}</p>
      </div>
      {next && (
        <div className="min-w-0 max-w-[15rem]">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-400">
            Next commitment
          </p>
          <p className="truncate font-semibold text-white">{next.event.title}</p>
          <p
            className={
              next.event.status === 'missed'
                ? 'text-[11px] font-semibold text-[#ffb3a8]'
                : 'text-[11px] text-ink-400'
            }
          >
            {next.event.status === 'missed'
              ? 'Will be missed'
              : `${relativeMinutes(next.minutesUntil)}${next.event.slackMin !== undefined ? ` · ${next.event.slackMin} min buffer` : ''}`}
          </p>
        </div>
      )}
    </div>
  );
}
