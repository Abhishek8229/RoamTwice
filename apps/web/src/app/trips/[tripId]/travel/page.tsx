'use client';

import Link from 'next/link';
import { use, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import {
  ArrowLeft,
  Bell,
  CalendarPlus,
  CloudSun,
  Check,
  CloudOff,
  MapPin,
  Navigation,
  Printer,
  RefreshCw,
  SkipForward,
  Timer,
  Wallet,
  Radio,
  Sparkles,
  X,
} from 'lucide-react';
import { scenarioFromActuals, type ScheduledEvent } from '@roamtwice/domain';
import { Badge, Button, Card, Slider, Spinner } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { PreferenceSuggestions, type PrefSuggestion } from '@/components/PreferenceSuggestions';
import { MyRecords } from '@/components/travel/MyRecords';
import { api, ApiError, newId } from '@/lib/api';
import { useSession } from '@/lib/auth-client';
import { clock, dateLabel, dur, inr, relativeMinutes } from '@/lib/format';
import {
  dismiss,
  enqueue,
  loadPack,
  offlineUser,
  rememberOfflineUser,
  purgeTrip,
  queued,
  savePack,
  warmOfflineAssets,
  syncTrip,
  type OfflinePack,
  type QueuedCommand,
} from '@/lib/offline';

/**
 * Travel Mode (F10): phone-first, works offline from the IndexedDB pack. Every action is queued
 * locally with a client ID and replayed on reconnect; nothing claims to be live while offline.
 */
export default function TravelPage({ params }: { params: Promise<{ tripId: string }> }) {
  const { tripId } = use(params);
  const { data: session, isPending } = useSession();
  const router = useRouter();
  // Offline, the session cannot be checked: fall back to the account whose pack is on this device.
  const [deviceUser, setDeviceUser] = useState<string | null>(null);
  useEffect(() => {
    if (session?.user.id) rememberOfflineUser(session.user.id);
    else if (!isPending) setDeviceUser(offlineUser());
  }, [session?.user.id, isPending]);
  const userId =
    session?.user.id ??
    (deviceUser && typeof navigator !== 'undefined' && !navigator.onLine ? deviceUser : undefined);
  const [pack, setPack] = useState<OfflinePack | null>(null);
  const [online, setOnline] = useState(true);
  const [queue, setQueue] = useState<QueuedCommand[]>([]);
  const [lastSync, setLastSync] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [useTripClock, setUseTripClock] = useState(true);
  const [offsetMin, setOffsetMin] = useState(0);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [sharing, setSharing] = useState<string | null>(null);
  const [offlineReady, setOfflineReady] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [learned, setLearned] = useState<PrefSuggestion[] | 'off' | null>(null);
  const [learning, setLearning] = useState(false);
  const [deciding, setDeciding] = useState<string | null>(null);
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now()), 30_000);
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      clearInterval(iv);
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  const refreshQueue = useCallback(async () => {
    if (userId) setQueue(await queued(userId, tripId));
  }, [userId, tripId]);

  const fetchPack = useCallback(async () => {
    if (!userId) return;
    try {
      const p = await api<OfflinePack>(`/api/v1/trips/${tripId}/offline-pack`);
      await savePack(p);
      setPack({ ...p, savedAt: Date.now() });
      void warmOfflineAssets().then(setOfflineReady);
      setOnline(true);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        await purgeTrip(userId, tripId);
        toast('You no longer have access to this trip. Its offline copy was removed.', 'risk');
        router.replace('/dashboard');
        return;
      }
      setOnline(false);
      const cached = await loadPack(userId, tripId);
      if (cached) setPack(cached);
    }
  }, [userId, tripId, router]);

  const sync = useCallback(async () => {
    if (!userId) return;
    setBusy(true);
    try {
      const r = await syncTrip(userId, tripId, pack?.revision.number);
      if (r.revoked) return router.replace('/dashboard');
      if (!r.offline) {
        setLastSync(Date.now());
        if (r.applied || r.duplicate) await fetchPack();
        if (r.rejected) toast(`${r.rejected} change(s) could not be applied — see below.`, 'risk');
      } else setOnline(false);
    } finally {
      await refreshQueue();
      setBusy(false);
    }
  }, [userId, tripId, pack?.revision.number, fetchPack, refreshQueue, router]);

  useEffect(() => {
    if (!userId) return;
    void (async () => {
      const cached = await loadPack(userId, tripId);
      if (cached) setPack(cached);
      await refreshQueue();
      await fetchPack();
      await sync();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, tripId]);
  useEffect(() => {
    if (online) void sync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  const ev = pack?.evaluation;
  const me = pack?.me.travelerId;
  const mine = useMemo(
    () =>
      ev && me
        ? ev.events
            .filter(
              (e) =>
                e.attendees.includes(me) &&
                e.status !== 'cancelled' &&
                e.status !== 'skipped' &&
                e.kind !== 'rest',
            )
            .sort((a, b) => a.start - b.start)
        : [],
    [ev, me],
  );
  const tripStart = ev?.tripStart ?? now;
  const tripEnd = ev?.tripEnd ?? now;
  const inTrip = now >= tripStart && now <= tripEnd;
  const t = useTripClock && !inTrip ? tripStart + offsetMin * 60_000 : now;
  const done = new Set([
    ...(pack?.actuals ?? []).map((a) => a.eventId),
    ...queue.filter((q) => q.type.startsWith('actual.')).map((q) => String(q.payload.eventId)),
  ]);
  const myRecords = (pack?.actuals ?? []).filter((a) => a.travelerId === me && a.eventId).length;
  const current = mine.find((e) => e.start <= t && t < e.end);
  const next = mine.find((e) => e.start > t);
  const missed = mine.filter((e) => e.end < t && e.experience && !done.has(e.id)).slice(-2);
  const nextFixed = mine.find((e) => e.fixed && e.start > t);
  const spentPlanned =
    ev && me
      ? ev.lines
          .filter((l) => l.travelerId === me && l.amountMinor !== null && l.spentAt <= t)
          .reduce((a, l) => a + (l.amountMinor ?? 0), 0)
      : 0;
  // Reminders are derived from the plan at the current (or preview) time. Nothing here is a push
  // notification; the card says so, and the calendar export is the way to get alerts.
  const reminders = useMemo(() => {
    if (!pack) return [];
    const zone = pack.document.zone;
    const out: { id: string; at: number; when: string; text: string }[] = [];
    const horizon = t + 24 * 60 * 60_000;
    if (now < tripStart)
      out.push({
        id: 'trip-start',
        at: tripStart,
        when: dateLabel(tripStart, zone).split(',')[0] ?? '',
        text: `Trip starts at ${clock(tripStart, zone)}.`,
      });
    for (const e of mine) {
      if (e.start <= t || e.start > horizon) continue;
      if (e.fixed)
        out.push({
          id: `fixed-${e.id}`,
          at: e.start,
          when: clock(e.start, zone),
          text: `Booked: ${e.title}. Fixed time, it will not wait.`,
        });
    }
    const soon = mine.find((e) => e.start > t && e.start - t <= 60 * 60_000 && !e.fixed);
    if (soon)
      out.push({
        id: `soon-${soon.id}`,
        at: soon.start,
        when: clock(soon.start, zone),
        text: `${soon.title} starts ${relativeMinutes(Math.round((soon.start - t) / 60000))}.`,
      });
    for (const c of pack.checklist) {
      if (c.doneAt || !c.dueAt) continue;
      const due = Date.parse(c.dueAt);
      if (due <= horizon)
        out.push({
          id: `item-${c.clientId}`,
          at: due,
          when: due < t ? 'overdue' : clock(due, zone),
          text: `Checklist: ${c.label}`,
        });
    }
    return out.sort((a, b) => a.at - b.at).slice(0, 6);
  }, [pack, mine, t, now, tripStart]);
  const [newItem, setNewItem] = useState('');
  const replan = useMemo(() => {
    if (!ev || !me) return { dayId: null, behindMin: 0, scenario: [], reasons: [] };
    // A correction replaces the time of the record it corrects; the original stays for the history.
    const mineRecorded = (pack?.actuals ?? []).filter((a) => a.travelerId === me);
    const fixes = new Map(
      mineRecorded
        .filter((a) => a.type === 'correction')
        .map((a) => [String((a.payload as { corrects?: string }).corrects ?? ''), a.observedAt]),
    );
    const recorded = [
      ...mineRecorded
        .filter((a) => a.type !== 'correction')
        .map((a) => ({
          type: a.type,
          eventId: a.eventId,
          observedAt: (a.id && fixes.get(a.id)) || a.observedAt,
          minutes: typeof a.payload.minutes === 'number' ? a.payload.minutes : null,
        })),
      ...queue
        .filter((q) => q.type.startsWith('actual.') && q.status === 'pending')
        .map((q) => ({
          type: q.type.slice('actual.'.length),
          eventId: String(q.payload.eventId ?? ''),
          observedAt: String(q.payload.observedAt ?? new Date(q.createdAt).toISOString()),
          minutes: typeof q.payload.minutes === 'number' ? q.payload.minutes : null,
        })),
    ];
    return scenarioFromActuals({ events: ev.events, actuals: recorded, travelerId: me, now: t });
  }, [ev, me, pack?.actuals, queue, t]);
  const pendingItems = useMemo(() => {
    const known = new Set((pack?.checklist ?? []).map((c) => c.clientId));
    return queue
      .filter(
        (q) =>
          q.type === 'checklist.toggle' &&
          q.status === 'pending' &&
          typeof q.payload.label === 'string' &&
          !known.has(String(q.payload.itemClientId)),
      )
      .map((q) => ({ clientId: String(q.payload.itemClientId), label: String(q.payload.label) }));
  }, [queue, pack?.checklist]);
  const place = (e?: ScheduledEvent) =>
    pack?.document.places.find((p) => p.id === (e?.placeId ?? e?.toPlaceId));

  const act = async (type: string, payload: Record<string, unknown>, label: string) => {
    if (!userId) return;
    await enqueue({ clientId: newId(type.split('.')[1] ?? 'cmd'), userId, tripId, type, payload });
    await refreshQueue();
    toast(
      online
        ? `${label} — syncing`
        : `${label} — saved on this device; will sync when you reconnect`,
      'ok',
    );
    if (navigator.onLine) await sync();
  };

  const learn = async () => {
    setLearning(true);
    try {
      const r = await api<{ personalization: boolean; suggestions: PrefSuggestion[] }>(
        `/api/v1/trips/${tripId}/me/learn`,
        { method: 'POST', json: {} },
      );
      setLearned(r.personalization ? r.suggestions : 'off');
    } catch (e) {
      toast((e as Error).message, 'risk');
    } finally {
      setLearning(false);
    }
  };
  const decide = async (id: string, decision: 'accept' | 'decline') => {
    setDeciding(id);
    try {
      await api(`/api/v1/me/profile/suggestions/${encodeURIComponent(id)}`, {
        method: 'POST',
        json: { decision },
      });
      setLearned((l) =>
        Array.isArray(l)
          ? l.map((s) =>
              s.id === id ? { ...s, status: decision === 'accept' ? 'accepted' : 'declined' } : s,
            )
          : l,
      );
      toast(
        decision === 'accept'
          ? 'Saved to your profile. New trips will use it.'
          : 'Dismissed. Your profile is unchanged.',
        'ok',
      );
    } catch (e) {
      toast((e as Error).message, 'risk');
    } finally {
      setDeciding(null);
    }
  };

  const startSharing = async () => {
    try {
      const g = await api<{ expiresAt: string }>(`/api/v1/trips/${tripId}/location-grants`, {
        method: 'POST',
        json: { hours: 2 },
      });
      setSharing(g.expiresAt);
      navigator.geolocation?.getCurrentPosition(
        (pos) =>
          void api(`/api/v1/trips/${tripId}/location`, {
            method: 'POST',
            json: { lng: pos.coords.longitude, lat: pos.coords.latitude },
          }).catch(() => undefined),
        () =>
          toast('Location permission was denied. The group just won’t see your position.', 'info'),
        { enableHighAccuracy: false, timeout: 10_000 },
      );
    } catch (e) {
      toast((e as Error).message, 'risk');
    }
  };
  const stopSharing = async () => {
    await api(`/api/v1/trips/${tripId}/location-grants`, { method: 'DELETE' }).catch(
      () => undefined,
    );
    setSharing(null);
    toast('Location sharing stopped.', 'ok');
  };

  if (isPending)
    return (
      <div className="grid h-dvh place-items-center">
        <Spinner />
      </div>
    );
  if (!userId) {
    return (
      <div className="mx-auto max-w-md p-6 text-center">
        <p>Sign in to open your trip.</p>
        <Link
          href={`/sign-in?next=/trips/${tripId}/travel`}
          className="mt-3 inline-block text-saffron underline"
        >
          Sign in
        </Link>
      </div>
    );
  }
  if (!pack)
    return (
      <div className="grid h-dvh place-items-center">
        <Spinner
          label={
            online ? 'Downloading your trip for offline use' : 'No offline copy on this device yet'
          }
        />
      </div>
    );

  const zone = pack.document.zone;
  const ageMin = pack.savedAt ? Math.round((Date.now() - pack.savedAt) / 60000) : 0;
  const pending = queue.filter((q) => q.status === 'pending');
  const rejected = queue.filter((q) => q.status === 'rejected');
  const focus = current ?? next;
  const dest = place(focus);

  return (
    <div className="surface-light min-h-dvh print:bg-white">
      <header className="sticky top-0 z-20 flex items-center gap-2 border-b border-black/10 bg-paper/95 px-3 py-2 backdrop-blur print:hidden">
        <Link
          href={`/trips/${tripId}`}
          className="grid size-10 place-items-center rounded-full hover:bg-black/5"
          aria-label="Back to Trip Studio"
        >
          <ArrowLeft className="size-5" />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-display text-lg font-bold">{pack.title}</h1>
          <p className="text-xs text-ink-600">
            Revision {pack.revision.number} · saved {ageMin < 1 ? 'just now' : `${ageMin} min ago`}
            {lastSync && ` · synced ${clock(lastSync, pack.document.zone)}`}
            {offlineReady && ' · ready offline'}
          </p>
        </div>
        <span
          role="status"
          className={clsx(
            'inline-flex items-center gap-1 rounded-pill px-2.5 py-1 text-xs font-bold',
            online ? 'bg-ok/15 text-[#0f6b47]' : 'bg-warn/20 text-[#7a4f00]',
          )}
        >
          {online ? (
            <RefreshCw className={clsx('size-3.5', busy && 'animate-spin')} />
          ) : (
            <CloudOff className="size-3.5" />
          )}
          {online
            ? pending.length
              ? `${pending.length} to sync`
              : 'Synced'
            : `Offline${pending.length ? ` · ${pending.length} waiting` : ''}`}
        </span>
      </header>

      <main id="main" className="mx-auto max-w-lg space-y-4 p-4">
        {!inTrip && (
          <Card className="!border-black/10 !bg-white">
            <p className="text-sm text-ink-700">
              {now < tripStart
                ? `Your trip starts ${dateLabel(tripStart, zone)}. Preview any moment:`
                : 'This trip has ended. Review a moment:'}
            </p>
            <div className="mt-2 text-ink-950 [&_*]:!text-ink-950">
              <Slider
                id="tt"
                label="Trip time"
                min={0}
                max={Math.max(60, Math.round((tripEnd - tripStart) / 60000))}
                step={15}
                value={offsetMin}
                onChange={setOffsetMin}
                format={(v) =>
                  `${dateLabel(tripStart + v * 60000, zone)} ${clock(tripStart + v * 60000, zone)}`
                }
              />
            </div>
            <label className="mt-1 flex items-center gap-2 text-xs text-ink-700">
              <input
                type="checkbox"
                checked={useTripClock}
                onChange={(e) => setUseTripClock(e.target.checked)}
              />{' '}
              Use preview time
            </label>
          </Card>
        )}

        <section
          aria-labelledby="next-h"
          className="rounded-[1.75rem] bg-ink-950 p-5 text-white shadow-float"
        >
          <p id="next-h" className="text-xs font-bold uppercase tracking-wider text-saffron">
            {current ? 'Now' : 'Next'} · {clock(t, zone)}
          </p>
          {focus ? (
            <>
              <h2 className="mt-1 font-display text-3xl font-bold leading-tight">{focus.title}</h2>
              <p className="mt-1 text-ink-200">
                {clock(focus.start, zone)}–{clock(focus.end, zone)}
                {current
                  ? ` · ${dur(Math.round((focus.end - t) / 60000))} left`
                  : ` · starts ${relativeMinutes(Math.round((focus.start - t) / 60000))}`}
                {focus.uncertain && ' · time uncertain'}
              </p>
              {dest && (
                <p className="mt-2 flex items-center gap-1.5 text-sm text-ink-300">
                  <MapPin className="size-4" /> {dest.name}
                </p>
              )}
              <div className="mt-4 grid grid-cols-2 gap-2">
                <Button
                  variant="primary"
                  size="lg"
                  icon={<Check className="size-5" />}
                  onClick={() =>
                    act(
                      'actual.checkin',
                      { eventId: focus.id, observedAt: new Date(t).toISOString() },
                      `Checked in at ${focus.title}`,
                    )
                  }
                >
                  Check in
                </Button>
                {dest && !dest.private ? (
                  <a
                    className="tactile inline-flex h-13 items-center justify-center gap-2 rounded-pill bg-white px-4 font-semibold text-ink-950"
                    href={`https://www.openstreetmap.org/directions?to=${dest.lngLat[1]}%2C${dest.lngLat[0]}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Navigation className="size-5" /> Directions
                  </a>
                ) : (
                  <span />
                )}
                <Button
                  variant="secondary"
                  icon={<Timer className="size-4" />}
                  onClick={() =>
                    act(
                      'actual.delay',
                      { eventId: focus.id, minutes: 30, observedAt: new Date(t).toISOString() },
                      'Running 30 min late recorded',
                    )
                  }
                >
                  Running late
                </Button>
                <Button
                  variant="secondary"
                  icon={<SkipForward className="size-4" />}
                  onClick={() =>
                    act(
                      'actual.skip',
                      { eventId: focus.id, observedAt: new Date(t).toISOString() },
                      `Skipped ${focus.title}`,
                    )
                  }
                >
                  Skip
                </Button>
              </div>
            </>
          ) : (
            <h2 className="mt-1 font-display text-2xl font-bold">
              Nothing else planned. Welcome home!
            </h2>
          )}
          {nextFixed && (
            <p
              className={clsx(
                'mt-4 rounded-2xl px-3 py-2 text-sm',
                nextFixed.status === 'missed' ? 'bg-risk/30' : 'bg-white/10',
              )}
            >
              Next booking: <strong>{nextFixed.title}</strong> at {clock(nextFixed.start, zone)} (
              {relativeMinutes(Math.round((nextFixed.start - t) / 60000))})
              {nextFixed.slackMin !== undefined &&
                ` · plan leaves ${nextFixed.slackMin} min buffer`}
            </p>
          )}
        </section>

        {missed.length > 0 && (
          <Card className="!border-warn/50 !bg-[#fff6e0] text-ink-950">
            <h3 className="font-semibold">Did you do these?</h3>
            <ul className="mt-2 space-y-2">
              {missed.map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-2 text-sm">
                  <span>
                    {e.title} · planned {clock(e.start, zone)}
                  </span>
                  <span className="flex gap-1">
                    <Button
                      size="sm"
                      variant="light"
                      onClick={() =>
                        act(
                          'actual.checkin',
                          {
                            eventId: e.id,
                            observedAt: new Date(e.start).toISOString(),
                            note: 'confirmed afterwards',
                          },
                          `Marked ${e.title} done`,
                        )
                      }
                    >
                      Yes
                    </Button>
                    <Button
                      size="sm"
                      variant="light"
                      onClick={() =>
                        act(
                          'actual.skip',
                          { eventId: e.id, observedAt: new Date(t).toISOString() },
                          `Marked ${e.title} skipped`,
                        )
                      }
                    >
                      Skipped
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {replan.scenario.length > 0 && (
          <Card className="!border-ember/40 !bg-white text-ink-950" aria-label="Replan">
            <h3 className="font-semibold">
              {replan.behindMin > 0
                ? `You are about ${dur(replan.behindMin)} behind the plan`
                : 'Your day has changed'}
            </h3>
            <ul className="mt-1 list-disc pl-5 text-sm text-ink-700">
              {replan.reasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            <Link
              href={`/trips/${tripId}`}
              className="mt-3 inline-block text-sm font-semibold text-ember-600 underline"
              onClick={() =>
                sessionStorage.setItem(
                  `roamtwice-trip-sandbox-${tripId}`,
                  JSON.stringify({ scenario: replan.scenario, locks: [], choices: [] }),
                )
              }
            >
              Replan the rest of the day →
            </Link>
            <p className="mt-1 text-xs text-ink-600">
              Opens a what-if in Trip Studio built from what you recorded. Nothing changes until the
              group applies a fix.
            </p>
          </Card>
        )}

        <Card className="!border-black/10 !bg-white text-ink-950">
          <h3 className="flex items-center gap-2 font-semibold">
            <Wallet className="size-4" /> Money
          </h3>
          <p className="mt-1 text-sm text-ink-700">
            Planned spend so far: <strong>{inr(spentPlanned)}</strong>
            {pack.evaluation.myBudget && (
              <>
                {' '}
                · left of your ceiling:{' '}
                {pack.evaluation.myBudget.ceilingMinor >= pack.evaluation.myBudget.spentMinor ? (
                  <strong>
                    {inr(
                      pack.evaluation.myBudget.ceilingMinor - pack.evaluation.myBudget.spentMinor,
                    )}
                  </strong>
                ) : (
                  <strong className="text-risk">
                    over by{' '}
                    {inr(
                      pack.evaluation.myBudget.spentMinor - pack.evaluation.myBudget.ceilingMinor,
                    )}
                  </strong>
                )}
              </>
            )}
          </p>
          <form
            className="mt-3 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const minor = Math.round(Number(amount.replace(/[^\d.]/g, '')) * 100);
              if (!minor) return;
              void act(
                'expense.add',
                {
                  kind: 'payment',
                  currency: pack.document.currency,
                  amountMinor: minor,
                  payerId: me,
                  split: pack.document.travelers.map((x) => ({ travelerId: x.id })),
                  note: note || undefined,
                  occurredAt: new Date(t).toISOString(),
                },
                `Recorded ${inr(minor)}`,
              );
              setAmount('');
              setNote('');
            }}
          >
            <label className="sr-only" htmlFor="q-amt">
              Amount
            </label>
            <input
              id="q-amt"
              inputMode="decimal"
              placeholder="₹ amount"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="h-12 w-28 rounded-2xl border border-black/15 px-3 text-base"
            />
            <label className="sr-only" htmlFor="q-note">
              What for
            </label>
            <input
              id="q-note"
              placeholder="Lunch, cab…"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="h-12 min-w-0 flex-1 rounded-2xl border border-black/15 px-3 text-base"
            />
            <Button type="submit" variant="primary">
              Add
            </Button>
          </form>
          <p className="mt-1 text-xs text-ink-600">
            Split equally between everyone. Adjust splits in Trip Studio → Money.
          </p>
        </Card>

        <Card className="!border-black/10 !bg-white text-ink-950">
          <h3 className="flex items-center gap-2 font-semibold">
            <Radio className="size-4" /> Location
          </h3>
          {sharing ? (
            <div className="mt-2 flex items-center justify-between gap-2 text-sm">
              <span>Sharing with the group until {clock(Date.parse(sharing), zone)}</span>
              <Button
                size="sm"
                variant="danger"
                icon={<X className="size-4" />}
                onClick={stopSharing}
              >
                Stop sharing
              </Button>
            </div>
          ) : (
            <div className="mt-2 flex items-center justify-between gap-2 text-sm">
              <span className="text-ink-700">Off. The group sees your check-ins only.</span>
              <Button size="sm" variant="light" disabled={!online} onClick={startSharing}>
                Share for 2 hours
              </Button>
            </div>
          )}
        </Card>

        {reminders.length > 0 && (
          <Card className="!border-black/10 !bg-white text-ink-950" aria-label="Reminders">
            <h3 className="flex items-center gap-2 font-semibold">
              <Bell className="size-4" /> Reminders
            </h3>
            <ul className="mt-2 space-y-1.5 text-sm">
              {reminders.map((r) => (
                <li key={r.id} className="flex gap-2">
                  <span className="w-20 shrink-0 font-mono text-xs leading-5 text-ink-600">
                    {r.when}
                  </span>
                  <span>{r.text}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-ink-600">
              Shown while this page is open; add the trip to your calendar for alerts.
            </p>
          </Card>
        )}

        {pack.weather && pack.weather.days.length > 0 && (
          <Card className="!border-black/10 !bg-white text-ink-950" aria-label="Weather">
            <h3 className="flex items-center gap-2 font-semibold">
              <CloudSun className="size-4" /> Weather
            </h3>
            <ul className="mt-2 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
              {pack.weather.days.map((w) => (
                <li key={w.date} className="rounded-xl bg-paper px-3 py-2">
                  <p className="text-xs font-semibold text-ink-600">
                    {dateLabel(Date.parse(`${w.date}T12:00:00Z`), 'UTC').split(',')[0]}
                  </p>
                  <p className="font-semibold">{w.summary}</p>
                  {w.tMaxC !== null && (
                    <p className="text-xs text-ink-700">
                      {Math.round(w.tMinC ?? w.tMaxC)}–{Math.round(w.tMaxC)}°C
                      {w.rainProbability !== null && ` · rain ${w.rainProbability}%`}
                    </p>
                  )}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-ink-600">
              {pack.weather.days[0]!.label === 'simulated'
                ? 'Sample weather for testing (not a forecast).'
                : `${pack.weather.days[0]!.source}, retrieved ${clock(Date.parse(pack.weather.days[0]!.retrievedAt), zone)}. Forecasts change; check again before outdoor stops.`}
            </p>
          </Card>
        )}

        <Card className="!border-black/10 !bg-white text-ink-950">
          <h3 className="font-semibold">Checklist</h3>
          {pack.checklist.length + pendingItems.length === 0 && (
            <p className="mt-1 text-sm text-ink-600">Nothing yet. Add what you must not forget.</p>
          )}
          <ul className="mt-2 space-y-1 text-sm">
            {pack.checklist.map((c) => (
              <li key={c.clientId}>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    defaultChecked={!!c.doneAt}
                    onChange={(e) =>
                      act(
                        'checklist.toggle',
                        { itemClientId: c.clientId, done: e.target.checked },
                        e.target.checked ? `Done: ${c.label}` : `Not done: ${c.label}`,
                      )
                    }
                  />
                  {c.label}
                </label>
              </li>
            ))}
            {pendingItems.map((c) => (
              <li key={c.clientId} className="flex items-center gap-2 text-ink-700">
                <input type="checkbox" disabled aria-label={`${c.label} (waiting to sync)`} />
                {c.label}
              </li>
            ))}
          </ul>
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const label = newItem.trim();
              if (!label) return;
              void act(
                'checklist.toggle',
                { itemClientId: newId('item'), label, done: false },
                `Added: ${label}`,
              );
              setNewItem('');
            }}
          >
            <label htmlFor="new-item" className="sr-only">
              New checklist item
            </label>
            <input
              id="new-item"
              placeholder="Power bank, ID card…"
              value={newItem}
              maxLength={200}
              onChange={(e) => setNewItem(e.target.value)}
              className="h-11 min-w-0 flex-1 rounded-2xl border border-black/15 px-3 text-base"
            />
            <Button type="submit" variant="light" size="sm">
              Add item
            </Button>
          </form>
        </Card>

        {(pending.length > 0 || rejected.length > 0) && (
          <Card className="!border-black/10 !bg-white text-ink-950" aria-live="polite">
            <h3 className="font-semibold">Changes on this device</h3>
            <ul className="mt-2 space-y-1 text-sm">
              {pending.map((q) => (
                <li key={q.clientId} className="flex justify-between">
                  <span>{q.type.replace('.', ' ')}</span>
                  <Badge tone="warn">waiting to sync</Badge>
                </li>
              ))}
              {rejected.map((q) => (
                <li key={q.clientId} className="flex items-center justify-between gap-2">
                  <span>
                    {q.type.replace('.', ' ')} — <span className="text-risk">{q.reason}</span>
                  </span>
                  <Button
                    size="sm"
                    variant="light"
                    onClick={() => dismiss(q.clientId).then(refreshQueue)}
                  >
                    Dismiss
                  </Button>
                </li>
              ))}
            </ul>
            <Button
              size="sm"
              variant="light"
              className="mt-2"
              busy={busy}
              onClick={() => void sync()}
            >
              Sync now
            </Button>
          </Card>
        )}

        <section aria-labelledby="today-h">
          <h3 id="today-h" className="mb-2 font-display text-lg font-bold text-ink-950">
            Your itinerary
          </h3>
          <ol className="space-y-1.5">
            {mine.map((e) => (
              <li
                key={e.id}
                className={clsx(
                  'flex items-center gap-3 rounded-2xl border border-black/10 bg-white px-3 py-2 text-sm text-ink-950',
                  e === focus && 'border-ember ring-2 ring-ember/30',
                  e.end < t && 'opacity-60',
                )}
              >
                <span className="w-24 shrink-0 font-mono text-xs text-ink-600">
                  {dateLabel(e.start, zone).split(',')[0]} {clock(e.start, zone)}
                </span>
                <span className="flex-1 font-medium">{e.title}</span>
                {done.has(e.id) && <Check className="size-4 text-ok" aria-label="recorded" />}
                {e.status === 'missed' && <Badge tone="risk">missed</Badge>}
              </li>
            ))}
          </ol>
        </section>

        {me && (
          <MyRecords
            tripId={tripId}
            travelerId={me}
            zone={zone}
            online={online}
            onCorrected={() => void fetchPack()}
            titleOf={(id) => pack.document.events.find((e) => e.id === id)?.title ?? 'the trip'}
          />
        )}

        {(now > tripEnd || myRecords > 0) && (
          <Card className="!border-black/10 !bg-white text-ink-950 print:hidden">
            <h3 className="flex items-center gap-2 font-semibold">
              <Sparkles className="size-4" /> Learn from this trip
            </h3>
            <p className="mt-1 text-sm text-ink-700">
              Compares your plan with the {myRecords} check-in{myRecords === 1 ? '' : 's'}, skips
              and delays you recorded and proposes specific profile changes. Nothing is saved unless
              you accept it.
            </p>
            {learned === null ? (
              <Button
                className="mt-3"
                size="sm"
                variant="light"
                busy={learning}
                disabled={!online || myRecords === 0}
                onClick={learn}
              >
                {online ? 'Suggest profile updates' : 'Available when you reconnect'}
              </Button>
            ) : learned === 'off' ? (
              <p className="mt-2 text-sm">
                Personalisation is off.{' '}
                <Link href="/settings" className="font-semibold text-ember-600 underline">
                  Turn it on in Settings
                </Link>{' '}
                to get suggestions.
              </p>
            ) : learned.some((s) => !s.status) ? (
              <div className="mt-3">
                <PreferenceSuggestions
                  light
                  items={learned}
                  busyId={deciding}
                  onDecide={(id, decision) => void decide(id, decision)}
                />
              </div>
            ) : (
              <p className="mt-2 text-sm text-ink-700">
                No changes suggested — your recorded day matched your profile.
              </p>
            )}
          </Card>
        )}
        <div className="flex flex-wrap gap-2 print:hidden">
          <a
            href={`/api/v1/trips/${tripId}/calendar.ics`}
            className="tactile inline-flex h-10 items-center gap-2 rounded-pill border border-black/15 bg-white px-4 text-sm font-semibold text-ink-950"
          >
            <CalendarPlus className="size-4" /> Add to calendar
          </a>
          <Button
            variant="light"
            size="md"
            icon={<Printer className="size-4" />}
            onClick={() => window.print()}
          >
            Print
          </Button>
        </div>
        <p className="text-xs text-ink-600">
          Offline copy expires {new Date(pack.purgeAfter).toLocaleDateString('en-IN')}. A device
          that is offline learns about removed access only after it reconnects. Contacts:{' '}
          {pack.contacts.map((c) => c.name).join(', ')}.
        </p>
      </main>
    </div>
  );
}
