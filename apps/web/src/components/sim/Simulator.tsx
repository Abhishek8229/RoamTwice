'use client';

import * as Tabs from '@radix-ui/react-tabs';
import clsx from 'clsx';
import dynamic from 'next/dynamic';
import {
  Crosshair,
  Gauge,
  Maximize2,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  SkipBack,
  SkipForward,
  Undo2,
  UserRound,
  ChevronUp,
  ChevronDown,
  Settings2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { EngineResult, Perturbation, PlanDocument } from '@roamtwice/domain';
import { buildPlayback } from '@roamtwice/simulation';
import { Badge, Button, Kbd, Switch } from '@/components/ui/primitives';
import { CostPanel } from './CostPanel';
import { Hud } from './Hud';
import { IssueList } from './IssueList';
import { Itinerary } from './Itinerary';
import { Timeline } from './Timeline';
import { WhatIf, type RepairView } from './WhatIf';
import { FlatMap } from '@/components/map/FlatMap';
import { MapLoading } from '@/components/map/MapLoading';
import type { TripMapHandle } from '@/components/map/TripMap';
import { createClock, SPEEDS } from '@/lib/playback/clock';
import { usePrefs, useReducedMotion } from '@/lib/prefs';

const TripMap = dynamic(() => import('@/components/map/TripMap').then((m) => m.TripMap), {
  ssr: false,
  loading: () => <MapLoading variant="map" label="Loading map…" />,
});

// The panel is mounted once (side panel on desktop, sheet on phones) so its field ids stay unique.
const DESKTOP = '(min-width: 48rem)';
const subscribeDesktop = (cb: () => void) => {
  const mq = window.matchMedia(DESKTOP);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};
const useDesktop = () =>
  useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(DESKTOP).matches,
    () => true,
  );

export interface SimulatorProps {
  plan: PlanDocument;
  baseline: EngineResult;
  disrupted: EngineResult;
  current: EngineResult;
  repair: RepairView | null;
  repairBusy?: boolean;
  scenario: readonly Perturbation[];
  locks: readonly string[];
  ceilings?: Readonly<Record<string, number>>;
  canUndo: boolean;
  canRedo: boolean;
  onSetPerturbation: (key: string, p: Perturbation | null) => void;
  onToggleLock: (id: string) => void;
  onApply: (which: 'best' | 'alternative') => void;
  applyLabel: string;
  canApply: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onReset: () => void;
  header: React.ReactNode;
  initialView: { center: readonly [number, number]; zoom: number };
  extraTabs?: { id: string; label: string; content: React.ReactNode }[];
  itineraryActions?: Parameters<typeof Itinerary>[0]['actions'];
  announce?: string;
  /** Live presence: other members' timeline/map cursors. */
  peers?: readonly {
    id: string;
    name: string;
    color: string;
    t?: number;
    selection?: string | null;
  }[];
  /** Called (throttled) when this member's playhead moves, and when their selection changes. */
  onCursor?: (timeMs: number) => void;
  onSelectionChange?: (eventId: string | null) => void;
}

export function Simulator(p: SimulatorProps) {
  const mapRef = useRef<TripMapHandle>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [follow, setFollow] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<'best' | 'alternative' | null>(null);
  const [fallback, setFallback] = useState<string | null>(null);
  const [tab, setTab] = useState('whatif');
  const [sheet, setSheet] = useState<'peek' | 'half' | 'full'>('peek');
  const [speedId, setSpeedId] = useState('fit');
  const [showSettings, setShowSettings] = useState(false);
  const [dayFocus, setDayFocus] = useState<string | null>(
    p.plan.days[p.plan.days.length - 1]?.id ?? null,
  );
  const prefs = usePrefs();
  const reduced = useReducedMotion();
  const desktop = useDesktop();

  // Preview shows the candidate; otherwise the current sandbox state.
  const previewResult = previewing ? p.repair?.[previewing]?.result : null;
  const shown = previewResult ?? p.current;
  const index = useMemo(() => buildPlayback(p.plan, shown), [p.plan, shown]);
  // Opens on the last day (the one with the deadline). Seeded here rather than in an effect so the
  // server-rendered HUD and timeline already show that moment.
  const [clockStore] = useState(() =>
    createClock({
      start: index.start,
      end: index.end,
      t: p.current.dayStarts[p.plan.days[p.plan.days.length - 1]!.id] ?? index.start,
      speed: SPEEDS.find((x) => x.id === speedId)!.value(index.end - index.start),
    }),
  );
  const playing = clockStore((s) => s.playing);
  const riskEventIds = useMemo(
    () => [
      ...new Set(shown.issues.filter((i) => i.severity === 'hard').flatMap((i) => i.eventIds)),
    ],
    [shown],
  );

  useEffect(() => {
    clockStore.getState().setRange(index.start, index.end, clockStore.getState().t);
    const sp = SPEEDS.find((x) => x.id === speedId)!;
    clockStore.getState().setSpeed(sp.value(index.end - index.start));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index.start, index.end]);

  // The one rAF driver for the clock.
  useEffect(() => {
    let raf = 0;
    const loop = (now: number) => {
      clockStore.getState().tick(now);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    const onVis = () => {
      // Re-anchor after tab suspension so time does not jump unexpectedly.
      if (document.visibilityState === 'visible') {
        const s = clockStore.getState();
        if (s.playing) s.seek(s.t);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [clockStore]);

  useEffect(() => setPreviewing(null), [p.scenario, p.locks]);

  // Share this member's playhead with the room: at most every 1.5 s, and only after it moves 1 min.
  const onCursor = useRef(p.onCursor);
  onCursor.current = p.onCursor;
  useEffect(() => {
    let last = -Infinity;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      const t = clockStore.getState().t;
      if (Math.abs(t - last) < 60e3) return;
      last = t;
      onCursor.current?.(t);
    };
    const unsub = clockStore.subscribe(() => {
      if (!timer) timer = setTimeout(flush, 1500);
    });
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [clockStore]);
  const onSelectionChange = useRef(p.onSelectionChange);
  onSelectionChange.current = p.onSelectionChange;
  useEffect(() => onSelectionChange.current?.(selected), [selected]);
  const peerPins = useMemo(
    () =>
      (p.peers ?? []).flatMap((x) => {
        const ev = p.plan.events.find((e) => e.id === x.selection);
        const place = p.plan.places.find((pl) => pl.id === (ev?.placeId ?? ev?.toPlaceId));
        return place && !place.private
          ? [{ id: x.id, name: x.name, color: x.color, lngLat: place.lngLat }]
          : [];
      }),
    [p.peers, p.plan],
  );

  const select = useCallback(
    (eventId: string) => {
      setSelected(eventId);
      const ev = p.plan.events.find((e) => e.id === eventId);
      const placeId = ev?.placeId ?? ev?.toPlaceId;
      const place = p.plan.places.find((x) => x.id === placeId);
      const sch = shown.events.find((e) => e.id === eventId);
      if (sch) clockStore.getState().seek(sch.start + 60e3);
      if (place && !place.private)
        mapRef.current?.flyTo(place.lngLat, place.kind === 'city' ? 9 : 15.2);
    },
    [p.plan, shown, clockStore],
  );

  const onKey = useCallback(
    (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (
        ['INPUT', 'SELECT', 'TEXTAREA'].includes(tag) ||
        (e.target as HTMLElement).getAttribute('role') === 'slider'
      )
        return;
      if (e.key === ' ' || e.key === 'k') {
        e.preventDefault();
        clockStore.getState().toggle();
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
        e.preventDefault();
        if (e.shiftKey) p.onRedo();
        else p.onUndo();
      }
    },
    [clockStore, p],
  );
  useEffect(() => {
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onKey]);

  const jumpDay = (dir: 1 | -1) => {
    const s = clockStore.getState();
    const starts = p.plan.days.map((d) => shown.dayStarts[d.id]!).sort((a, b) => a - b);
    const target =
      dir > 0
        ? starts.find((x) => x > s.t + 60e3)
        : [...starts].reverse().find((x) => x < s.t - 60e3);
    s.seek(target ?? (dir > 0 ? s.end : s.start));
  };

  // Keep the map's bottom controls (zoom, attribution, scale on phones) above the playback dock
  // instead of underneath it; map.css reads the variable.
  const rootRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    const dock = dockRef.current;
    if (!root || !dock) return;
    const place = () =>
      root.style.setProperty(
        '--map-controls-bottom',
        `${dock.offsetHeight + parseFloat(getComputedStyle(dock).bottom || '0')}px`,
      );
    place();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(place);
    ro.observe(dock);
    return () => ro.disconnect();
  }, []);
  const hardCount = shown.issues.filter((i) => i.severity === 'hard').length;
  const evidenceCount = shown.issues.filter((i) => i.severity === 'evidence').length;

  const panel = (
    <Tabs.Root value={tab} onValueChange={setTab} className="flex h-full min-h-0 flex-col">
      <Tabs.List
        aria-label="Trip panels"
        // One scrollable row: nine wrapped tabs used to take three rows of a short panel.
        className="flex shrink-0 snap-x gap-1 overflow-x-auto overscroll-x-contain border-b border-white/8 px-3 pb-2 [scrollbar-width:thin]"
      >
        {[
          { id: 'whatif', label: 'What if' },
          { id: 'plan', label: 'Itinerary' },
          { id: 'costs', label: 'Costs' },
          { id: 'issues', label: `Checks${hardCount ? ` · ${hardCount}` : ''}` },
          ...(p.extraTabs ?? []).map((t) => ({ id: t.id, label: t.label })),
        ].map((t) => (
          <Tabs.Trigger
            key={t.id}
            value={t.id}
            className="h-9 shrink-0 snap-start whitespace-nowrap rounded-pill px-3 text-sm font-semibold text-ink-300 transition-colors hover:text-white data-[state=active]:bg-white data-[state=active]:text-ink-950"
          >
            {t.label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">
        <Tabs.Content value="whatif">
          <WhatIf
            plan={p.plan}
            scenario={p.scenario}
            disrupted={p.disrupted}
            repair={p.repair}
            repairBusy={p.repairBusy}
            previewing={previewing}
            onSet={p.onSetPerturbation}
            onPreview={setPreviewing}
            onApply={(w) => {
              setPreviewing(null);
              p.onApply(w);
            }}
            applyLabel={p.applyLabel}
            canApply={p.canApply}
          />
        </Tabs.Content>
        <Tabs.Content value="plan">
          <p className="mb-3 text-xs text-ink-400">
            Tap the lock to protect a stop: repairs will never remove or shorten it.
          </p>
          <Itinerary
            plan={p.plan}
            result={shown}
            baseline={p.baseline}
            selectedEventId={selected}
            locks={p.locks}
            onSelect={select}
            onToggleLock={p.onToggleLock}
            actions={p.itineraryActions}
          />
        </Tabs.Content>
        <Tabs.Content value="costs">
          <CostPanel
            plan={p.plan}
            result={shown}
            compareTo={p.baseline}
            ceilings={p.ceilings}
            focusTravelerId={follow}
          />
        </Tabs.Content>
        <Tabs.Content value="issues">
          <IssueList issues={shown.issues} onJump={select} onRepair={() => setTab('whatif')} />
        </Tabs.Content>
        {(p.extraTabs ?? []).map((t) => (
          <Tabs.Content key={t.id} value={t.id}>
            {t.content}
          </Tabs.Content>
        ))}
      </div>
    </Tabs.Root>
  );

  return (
    <div ref={rootRef} className="relative h-dvh w-full overflow-hidden bg-ink-950">
      <main id="main" className="absolute inset-0">
        {fallback ? (
          <FlatMap
            plan={p.plan}
            index={index}
            clock={clockStore}
            reason={fallback}
            riskEventIds={riskEventIds}
          />
        ) : (
          <TripMap
            ref={mapRef}
            plan={p.plan}
            peerPins={peerPins}
            index={index}
            clock={clockStore}
            selectedEventId={selected}
            followTravelerId={follow}
            riskEventIds={riskEventIds}
            onSelectPlace={(placeId) => {
              const ev = shown.events.find((e) => e.placeId === placeId || e.toPlaceId === placeId);
              if (ev) {
                setSelected(ev.id);
                setTab('plan');
                setSheet((s) => (s === 'peek' ? 'half' : s));
              }
            }}
            onSelectTraveler={(id) => setFollow(id)}
            onUserMove={() => setFollow(null)}
            onFallback={setFallback}
            initialView={{ center: p.initialView.center, zoom: p.initialView.zoom }}
          />
        )}
      </main>

      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-col gap-2 p-3 md:left-[26.5rem] md:flex-row md:justify-end">
        <div className="pointer-events-auto md:hidden">{p.header}</div>
        <div className="pointer-events-auto">
          <Hud plan={p.plan} index={index} clockStore={clockStore} followId={follow} />
        </div>
      </div>

      {/* Desktop side panel */}
      {desktop && (
        <aside
          className="absolute bottom-[12.5rem] left-3 top-3 z-20 hidden w-[25rem] flex-col gap-2 md:flex"
          aria-label="Trip controls"
        >
          <div className="shrink-0">{p.header}</div>
          <div className="glass min-h-0 flex-1 rounded-card pt-3 shadow-float">{panel}</div>
        </aside>
      )}
      {/* Mobile: panels open as a sheet over the map; the dock stays compact */}
      {!desktop && sheet !== 'peek' && (
        <aside
          className="fixed inset-x-0 bottom-0 top-[18dvh] z-40 border-t border-white/10 bg-ink-900 flex flex-col rounded-t-[1.75rem] pt-2 shadow-float md:hidden"
          aria-label="Trip controls"
        >
          <div className="flex items-center justify-between px-4 pb-1">
            <span className="h-1 w-10 rounded-full bg-white/30" aria-hidden />
            <button
              className="flex h-10 items-center gap-1 rounded-pill px-3 text-sm font-semibold hover:bg-white/10"
              onClick={() => setSheet('peek')}
            >
              <ChevronDown className="size-4" /> Back to the map
            </button>
          </div>
          <div className="min-h-0 flex-1">{panel}</div>
        </aside>
      )}
      {/* Playback dock */}
      <section
        ref={dockRef}
        className="glass absolute inset-x-3 bottom-3 z-30 rounded-card px-3 pb-3 pt-2 shadow-float md:left-[26.5rem]"
        aria-label="Playback"
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            className="md:hidden"
            onClick={() => setSheet('half')}
            aria-expanded={sheet !== 'peek'}
            icon={<ChevronUp className="size-4" />}
          >
            Panels
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="max-md:hidden"
            onClick={() => jumpDay(-1)}
            aria-label="Previous day"
          >
            <SkipBack className="size-4" />
          </Button>
          <Button
            size="md"
            variant="primary"
            onClick={() => clockStore.getState().toggle()}
            aria-label={playing ? 'Pause' : 'Play'}
            className="w-24"
          >
            {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
            {playing ? 'Pause' : 'Play'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="max-md:hidden"
            onClick={() => jumpDay(1)}
            aria-label="Next day"
          >
            <SkipForward className="size-4" />
          </Button>
          <label className="sr-only" htmlFor="speed">
            Playback speed
          </label>
          <select
            id="speed"
            value={speedId}
            onChange={(e) => {
              setSpeedId(e.target.value);
              clockStore
                .getState()
                .setSpeed(
                  SPEEDS.find((x) => x.id === e.target.value)!.value(index.end - index.start),
                );
            }}
            className="h-9 max-w-[8.5rem] rounded-pill border border-white/10 bg-ink-800 px-3 text-xs font-semibold md:max-w-none"
          >
            {SPEEDS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
          <label className="sr-only" htmlFor="follow">
            Follow traveler
          </label>
          <div className="flex items-center gap-1">
            <UserRound className="size-4 text-ink-400" aria-hidden />
            <select
              id="follow"
              value={follow ?? ''}
              onChange={(e) => setFollow(e.target.value || null)}
              className="h-9 max-w-[8.5rem] rounded-pill border border-white/10 bg-ink-800 px-3 text-xs font-semibold md:max-w-none"
            >
              <option value="">Free camera</option>
              {p.plan.travelers
                .filter((t) => !shown.withdrawn.includes(t.id))
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    Follow {t.name}
                  </option>
                ))}
            </select>
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="max-md:hidden"
            onClick={() => mapRef.current?.fitTrip()}
            aria-label="Show the whole trip"
          >
            <Maximize2 className="size-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="max-md:hidden"
            onClick={() => {
              setFollow(null);
              mapRef.current?.recenter();
            }}
            aria-label="Recenter"
          >
            <Crosshair className="size-4" />
          </Button>
          <div className="ml-auto flex items-center gap-1">
            {hardCount > 0 ? (
              <Badge tone="risk">
                {hardCount} conflict{hardCount > 1 ? 's' : ''}
              </Badge>
            ) : (
              <Badge tone="ok">Feasible</Badge>
            )}
            {evidenceCount > 0 && <Badge tone="unknown">{evidenceCount} unknown</Badge>}
            {previewing && <Badge tone="warn">Previewing repair</Badge>}
            <Button
              size="sm"
              variant="ghost"
              onClick={p.onUndo}
              disabled={!p.canUndo}
              aria-label="Undo"
            >
              <Undo2 className="size-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={p.onRedo}
              disabled={!p.canRedo}
              aria-label="Redo"
            >
              <Redo2 className="size-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={p.onReset}
              aria-label="Reset to the original plan"
            >
              <RotateCcw className="size-4" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setShowSettings((v) => !v)}
              aria-expanded={showSettings}
              aria-label="Display settings"
            >
              <Settings2 className="size-4" />
            </Button>
          </div>
        </div>
        {showSettings && (
          <div className="mt-2 grid gap-x-6 rounded-2xl bg-white/5 px-3 py-1 sm:grid-cols-2 lg:grid-cols-4">
            <Switch
              id="s-motion"
              label="Reduce motion"
              checked={reduced}
              onChange={(v) => prefs.set({ reducedMotion: v })}
            />
            <Switch
              id="s-low"
              label="Low-power graphics"
              description="No terrain or 3D buildings"
              checked={prefs.lowPower}
              onChange={(v) => prefs.set({ lowPower: v })}
            />
            <Switch
              id="s-terrain"
              label="Terrain"
              checked={prefs.terrain}
              onChange={(v) => prefs.set({ terrain: v })}
            />
            <Switch
              id="s-2d"
              label="Simple 2D map"
              checked={!!fallback}
              onChange={(v) => setFallback(v ? 'chosen in settings' : null)}
            />
          </div>
        )}
        <div className="mt-2 hidden items-center gap-2 text-[11px] text-ink-400 md:flex">
          <Gauge className="size-3.5" aria-hidden />
          <span>Zoom:</span>
          <button
            className={clsx('rounded-pill px-2 py-0.5', !dayFocus && 'bg-white/15 text-white')}
            onClick={() => setDayFocus(null)}
          >
            Whole trip
          </button>
          {p.plan.days.map((d) => (
            <button
              key={d.id}
              className={clsx(
                'rounded-pill px-2 py-0.5',
                dayFocus === d.id && 'bg-white/15 text-white',
              )}
              onClick={() => setDayFocus(d.id)}
            >
              {d.label}
            </button>
          ))}
          <span className="ml-auto hidden sm:inline">
            <Kbd>Space</Kbd> play · <Kbd>←</Kbd>
            <Kbd>→</Kbd> 5 min · <Kbd>Ctrl Z</Kbd> undo
          </span>
        </div>
        <div className="mt-5 pl-0">
          <Timeline
            plan={p.plan}
            result={shown}
            clock={clockStore}
            selectedEventId={selected}
            riskEventIds={riskEventIds}
            onSelect={select}
            focusDayId={dayFocus}
            peers={p.peers}
          />
        </div>
      </section>
      <p className="sr-only" aria-live="assertive">
        {p.announce}
        {previewing ? ' Previewing a repair.' : ''}
      </p>
    </div>
  );
}
