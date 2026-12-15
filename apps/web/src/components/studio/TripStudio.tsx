'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Minus,
  Plus,
  Trash2,
  Wifi,
  WifiOff,
  Luggage,
  Film,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { EngineResult, PlanCommand, ScheduledEvent } from '@roamtwice/domain';
import { Simulator } from '@/components/sim/Simulator';
import type { RepairView } from '@/components/sim/WhatIf';
import { Badge, ErrorNote, Spinner } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, ApiError, newId } from '@/lib/api';
import { createSandbox, type SandboxSnapshot } from '@/lib/sandbox';
import { canEdit, useBranch, useTrip, useTripSocket } from '@/lib/trip';
import { useRequireUser } from '@/lib/useRequireUser';
import { GroupPanel } from './GroupPanel';
import { HistoryPanel } from './HistoryPanel';
import { MoneyPanel } from './MoneyPanel';
import { StressPanel } from './StressPanel';
import { AddPanel } from './AddPanel';

type PreviewResponse = RepairView & { previewId: string; disrupted: EngineResult };

export function TripStudio({ tripId }: { tripId: string }) {
  const { user } = useRequireUser();
  const router = useRouter();
  const params = useSearchParams();
  const qc = useQueryClient();
  const trip = useTrip(tripId);
  const branchId =
    params.get('branch') ?? trip.data?.trip.lastBranchId ?? trip.data?.branches[0]?.id ?? null;
  const head = useBranch(tripId, branchId);
  const [sandbox] = useState(() => createSandbox(loadSandbox(tripId)));
  const sb = sandbox();
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const socket = useTripSocket(tripId, {
    onRevoked: () => {
      void qc.invalidateQueries({ queryKey: ['trip', tripId] });
      api(`/api/v1/trips/${tripId}`).catch(() => {
        toast('Your access to this trip was removed.', 'risk');
        router.replace('/dashboard');
      });
    },
  });

  const role = trip.data?.me.role;
  const editable = canEdit(role);
  const rev = head.data?.revision.number;

  // Server-side what-if preview (uses private budgets the browser never sees). Debounced, cancellable.
  useEffect(() => {
    if (!head.data || !branchId) return;
    if (!sb.scenario.length) {
      setPreview(null);
      return;
    }
    const ctl = new AbortController();
    abort.current?.abort();
    abort.current = ctl;
    setPreviewBusy(true);
    const t = setTimeout(() => {
      api<PreviewResponse>(`/api/v1/trips/${tripId}/branches/${branchId}/scenarios/preview`, {
        method: 'POST',
        json: { baseRevision: rev, scenario: sb.scenario, locks: sb.locks },
        signal: ctl.signal,
      })
        .then((r) => setPreview(r))
        .catch((e) => {
          if ((e as Error).name === 'AbortError') return;
          if (e instanceof ApiError && e.code === 'stale_revision') void head.refetch();
          else toast((e as Error).message, 'risk');
        })
        .finally(() => !ctl.signal.aborted && setPreviewBusy(false));
    }, 250);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sb.scenario, sb.locks, rev, branchId, tripId]);

  useEffect(() => {
    sessionStorage.setItem(
      `roamtwice-trip-sandbox-${tripId}`,
      JSON.stringify({ scenario: sb.scenario, locks: sb.locks, choices: [] }),
    );
  }, [sb.scenario, sb.locks, tripId]);

  useEffect(() => {
    if (branchId) socket.sendPresence({ branchId, viewing: 'studio' });
    const iv = setInterval(
      () => branchId && socket.sendPresence({ branchId, viewing: 'studio' }),
      30_000,
    );
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchId, socket.status]);

  const commit = async (commands: PlanCommand[], message: string): Promise<boolean> => {
    if (!head.data || !branchId) return false;
    setSaving(true);
    try {
      await api(`/api/v1/trips/${tripId}/branches/${branchId}/revisions`, {
        method: 'POST',
        json: {
          baseRevision: head.data.revision.number,
          requestId: newId('commit'),
          message,
          commands,
        },
      });
      await qc.invalidateQueries({ queryKey: ['branch', tripId, branchId] });
      toast(`Saved: ${message}`, 'ok');
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'stale_revision') {
        toast(
          'Someone else changed the plan. Showing the latest version — please redo your change.',
          'risk',
        );
        await head.refetch();
      } else toast((e as Error).message, 'risk');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const doc = head.data?.document;
  const baseline = head.data?.evaluation as EngineResult | undefined;
  const disrupted = preview?.disrupted ?? baseline;
  const repairView: RepairView | null = preview;

  const actions = useMemo(() => {
    if (!editable || !doc) return undefined;
    // Keyboard-operable editing (alternative to drag): reorder, adjust duration, remove.
    return function Actions(e: ScheduledEvent) {
      if (e.kind === 'rest' || e.fixed) return null;
      const dayEvents = doc.events.filter((x) => x.dayId === e.dayId);
      const idx = dayEvents.findIndex((x) => x.id === e.id);
      const prev = dayEvents[idx - 1];
      const next = dayEvents[idx + 1];
      const ev = doc.events.find((x) => x.id === e.id)!;
      return (
        <span className="flex items-center gap-0.5 md:hidden md:group-focus-within:flex md:group-hover:flex">
          <IconBtn
            label={`Move ${e.title} earlier`}
            disabled={!prev || saving}
            onClick={() =>
              prev &&
              commit(
                [{ type: 'event.reorder', eventId: e.id, beforeEventId: prev.id }],
                `Moved ${e.title} earlier`,
              )
            }
          >
            <ArrowUp className="size-3.5" />
          </IconBtn>
          <IconBtn
            label={`Move ${e.title} later`}
            disabled={!next || saving}
            onClick={() =>
              next &&
              commit(
                [{ type: 'event.reorder', eventId: next.id, beforeEventId: e.id }],
                `Moved ${e.title} later`,
              )
            }
          >
            <ArrowDown className="size-3.5" />
          </IconBtn>
          <IconBtn
            label={`Shorten ${e.title} by 15 minutes`}
            disabled={
              saving || ev.durationMin === null || ev.durationMin <= (ev.minDurationMin ?? 15)
            }
            onClick={() =>
              commit(
                [
                  {
                    type: 'event.update',
                    eventId: e.id,
                    patch: {
                      durationMin: Math.max(ev.minDurationMin ?? 0, (ev.durationMin ?? 0) - 15),
                    },
                  },
                ],
                `Shortened ${e.title}`,
              )
            }
          >
            <Minus className="size-3.5" />
          </IconBtn>
          <IconBtn
            label={`Lengthen ${e.title} by 15 minutes`}
            disabled={saving || ev.durationMin === null}
            onClick={() =>
              commit(
                [
                  {
                    type: 'event.update',
                    eventId: e.id,
                    patch: { durationMin: (ev.durationMin ?? 0) + 15 },
                  },
                ],
                `Lengthened ${e.title}`,
              )
            }
          >
            <Plus className="size-3.5" />
          </IconBtn>
          <IconBtn
            label={`Remove ${e.title}`}
            disabled={saving}
            onClick={() => {
              if (
                window.confirm(
                  `Remove “${e.title}” from the plan? Its costs are removed too. You can restore it from History.`,
                )
              )
                void commit([{ type: 'event.remove', eventId: e.id }], `Removed ${e.title}`);
            }}
          >
            <Trash2 className="size-3.5" />
          </IconBtn>
        </span>
      );
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editable, doc, saving]);

  if (!user || trip.isLoading || head.isLoading)
    return (
      <div className="grid h-dvh place-items-center">
        <Spinner label="Opening your trip" />
      </div>
    );
  if (trip.error || head.error) {
    return (
      <div className="mx-auto max-w-lg p-8">
        <ErrorNote
          error={trip.error ?? head.error}
          onRetry={() => {
            void trip.refetch();
            void head.refetch();
          }}
        />
        <Link href="/dashboard" className="mt-4 inline-block text-sm text-saffron">
          Back to your trips
        </Link>
      </div>
    );
  }
  if (!doc || !baseline || !trip.data || !head.data || !disrupted) return null;
  // Centre on where the trip actually happens: the place hosting the most stationary stops.
  const counts = new Map<string, number>();
  for (const e of doc.events)
    if (e.placeId) counts.set(e.placeId, (counts.get(e.placeId) ?? 0) + 1);
  const hubId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const first =
    doc.places.find((p) => p.id === hubId && !p.private) ??
    doc.places.find((p) => !p.private) ??
    doc.places[0];
  const others = socket.presence.filter(
    (p) => !trip.data!.members.find((m) => m.isMe && m.travelerId === p.travelerId),
  );

  const colorOf = (travelerId?: string) =>
    doc.travelers.find((t) => t.id === travelerId)?.color ?? '#e6ebf6';
  const peers = others
    .filter((p) => p.viewing === 'studio')
    .map((p) => ({
      id: p.clientId,
      name: p.name,
      color: colorOf(p.travelerId),
      t: p.timeMs,
      selection: p.selection ?? null,
    }));

  return (
    <Simulator
      key={`${branchId}`}
      peers={peers}
      onCursor={(timeMs) => socket.sendCursor(timeMs)}
      onSelectionChange={(selection) =>
        branchId && socket.sendPresence({ branchId, viewing: 'studio', selection })
      }
      plan={doc}
      baseline={baseline}
      disrupted={disrupted}
      current={disrupted}
      repair={repairView}
      repairBusy={previewBusy}
      scenario={sb.scenario}
      locks={sb.locks}
      ceilings={
        head.data.evaluation.myBudget
          ? { [head.data.me.travelerId]: head.data.evaluation.myBudget.ceilingMinor }
          : undefined
      }
      canUndo={sb.past.length > 0}
      canRedo={sb.future.length > 0}
      onSetPerturbation={sb.setPerturbation}
      onToggleLock={sb.toggleLock}
      onApply={async (which) => {
        if (!preview) return;
        try {
          await api(`/api/v1/trips/${tripId}/branches/${branchId}/scenarios/apply`, {
            method: 'POST',
            json: {
              previewId: preview.previewId,
              candidate: which,
              baseRevision: head.data!.revision.number,
              requestId: newId('apply'),
            },
          });
          sb.reset();
          await qc.invalidateQueries({ queryKey: ['branch', tripId, branchId] });
          toast('Repair applied as a new revision. Undo it from History.', 'ok');
        } catch (e) {
          toast((e as Error).message, 'risk');
          if (e instanceof ApiError && e.code === 'stale_revision') void head.refetch();
        }
      }}
      applyLabel="Apply to plan"
      canApply={editable}
      onUndo={sb.undo}
      onRedo={sb.redo}
      onReset={sb.reset}
      initialView={{
        center: first?.lngLat ?? [77.2, 28.6],
        zoom: doc.places.length > 3 ? 12.2 : 9,
      }}
      itineraryActions={actions}
      announce={
        disrupted.feasible
          ? 'Plan is feasible.'
          : `${disrupted.issues.filter((i) => i.severity === 'hard').length} conflicts.`
      }
      extraTabs={[
        {
          id: 'group',
          label: 'Group',
          content: (
            <GroupPanel tripId={tripId} info={trip.data} head={head.data} presence={others} />
          ),
        },
        {
          id: 'history',
          label: 'History',
          content: (
            <HistoryPanel tripId={tripId} info={trip.data} head={head.data} branchId={branchId!} />
          ),
        },
        {
          id: 'stress',
          label: 'Stress',
          content: (
            <StressPanel
              tripId={tripId}
              head={head.data}
              branchId={branchId!}
              branches={trip.data.branches}
              onReplay={(s) => sb.commit({ scenario: s, choices: [] })}
            />
          ),
        },
        {
          id: 'money',
          label: 'Money',
          content: (
            <MoneyPanel tripId={tripId} doc={doc} me={head.data.me.travelerId} role={role} />
          ),
        },
        ...(editable
          ? [
              {
                id: 'add',
                label: 'Add stop',
                content: (
                  <AddPanel
                    tripId={tripId}
                    branchId={branchId!}
                    revision={head.data.revision.number}
                    doc={doc}
                    saving={saving}
                    onAdd={(cmds, msg) => commit(cmds, msg)}
                  />
                ),
              },
            ]
          : []),
      ]}
      header={
        <div className="glass rounded-2xl p-3 shadow-float">
          <div className="flex items-center gap-2">
            <Link
              href="/dashboard"
              className="grid size-9 place-items-center rounded-full hover:bg-white/10"
              aria-label="Back to your trips"
            >
              <ArrowLeft className="size-4" />
            </Link>
            <div className="min-w-0 flex-1">
              <h1 className="truncate font-display text-lg font-semibold leading-tight">
                {doc.title}
              </h1>
              <p className="truncate text-xs text-ink-300">
                {head.data.branch.name} · revision {head.data.revision.number} · you are {role}
                {saving && ' · saving…'}
              </p>
            </div>
            <span
              title={
                socket.status === 'live' ? 'Live updates on' : 'Reconnecting — edits still save'
              }
              className={socket.status === 'live' ? 'text-mint' : 'text-ink-400'}
            >
              {socket.status === 'live' ? (
                <Wifi className="size-4" aria-label="Live" />
              ) : (
                <WifiOff className="size-4" aria-label="Offline" />
              )}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {trip.data.trip.status === 'approved' && <Badge tone="ok">Finalised</Badge>}
            {doc.sample && <Badge tone="sample">Sample data</Badge>}
            {others.length > 0 && (
              <span className="flex items-center gap-1 text-xs text-ink-300" aria-label="Also here">
                {others.slice(0, 4).map((p) => (
                  <span key={p.clientId} className="rounded-pill bg-white/10 px-2 py-0.5">
                    {p.name}
                  </span>
                ))}
              </span>
            )}
            <Link
              href={`/trips/${tripId}/travel`}
              className="ml-auto inline-flex h-8 items-center gap-1 rounded-pill bg-white/10 px-3 text-xs font-semibold hover:bg-white/20"
            >
              <Luggage className="size-3.5" /> Travel mode
            </Link>
            <Link
              href={`/trips/${tripId}/memories`}
              className="inline-flex h-8 items-center gap-1 rounded-pill bg-white/10 px-3 text-xs font-semibold hover:bg-white/20"
            >
              <Film className="size-3.5" /> Memories
            </Link>
          </div>
        </div>
      }
    />
  );
}

function IconBtn({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-8 place-items-center rounded-full text-ink-300 hover:bg-white/10 hover:text-white disabled:opacity-30"
    >
      {children}
    </button>
  );
}

function loadSandbox(tripId: string): SandboxSnapshot {
  if (typeof window === 'undefined') return { scenario: [], locks: [], choices: [] };
  try {
    const raw = sessionStorage.getItem(`roamtwice-trip-sandbox-${tripId}`);
    if (raw) {
      const s = JSON.parse(raw) as SandboxSnapshot;
      return { scenario: s.scenario ?? [], locks: s.locks ?? [], choices: [] };
    }
  } catch {
    /* ignore */
  }
  return { scenario: [], locks: [], choices: [] };
}
