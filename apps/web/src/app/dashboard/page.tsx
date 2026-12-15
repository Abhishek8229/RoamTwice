'use client';

import * as Dialog from '@radix-ui/react-dialog';
import Link from 'next/link';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, Copy, Map, Plus, Users, Play, Trash2 } from 'lucide-react';
import { AppShell, Field, inputClass, PageTitle } from '@/components/AppShell';
import { Badge, Button, Card, EmptyState, ErrorNote, Spinner } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, newId } from '@/lib/api';
import { useRequireUser } from '@/lib/useRequireUser';

interface TripItem {
  id: string;
  title: string;
  status: string;
  role: string;
  startsOn: string | null;
  endsOn: string | null;
  members: number;
  lastBranchId: string | null;
  updatedAt: string;
  invited: boolean;
}

const GROUPS: { id: string; label: string; match: (t: TripItem) => boolean }[] = [
  { id: 'invited', label: 'Invitations', match: (t) => t.invited },
  { id: 'active', label: 'Travelling now', match: (t) => t.status === 'active' },
  { id: 'upcoming', label: 'Upcoming (approved)', match: (t) => t.status === 'approved' },
  {
    id: 'drafts',
    label: 'Planning',
    match: (t) => t.status === 'planning' || t.status === 'draft',
  },
  { id: 'done', label: 'Completed', match: (t) => t.status === 'completed' },
  { id: 'archived', label: 'Archived', match: (t) => t.status === 'archived' },
];

function NewTripDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [startDate, setStartDate] = useState('');
  const [days, setDays] = useState(3);
  const create = useMutation({
    mutationFn: (body: unknown) =>
      api<{ tripId: string; branchId: string }>('/api/v1/trips', {
        method: 'POST',
        json: body,
        idempotencyKey: newId('trip'),
      }),
    onSuccess: (r) => router.push(`/trips/${r.tripId}`),
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="primary" icon={<Plus className="size-4" />}>
          New trip
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(92vw,28rem)] -translate-x-1/2 -translate-y-1/2 rounded-card border border-white/10 bg-ink-900 p-5 shadow-float">
          <Dialog.Title className="font-display text-xl font-bold">Start a trip</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-ink-300">
            A blank plan you fill in, or a copy of the Jaipur sample to adapt.
          </Dialog.Description>
          <form
            className="mt-4 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate({
                source: 'blank',
                title,
                startDate,
                days,
                zone: 'Asia/Kolkata',
                currency: 'INR',
              });
            }}
          >
            <Field id="t-title" label="Trip name">
              <input
                id="t-title"
                className={inputClass}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                maxLength={120}
                placeholder="Goa with the band"
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field id="t-start" label="First day">
                <input
                  id="t-start"
                  type="date"
                  className={inputClass}
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  required
                />
              </Field>
              <Field id="t-days" label="Days">
                <input
                  id="t-days"
                  type="number"
                  min={1}
                  max={30}
                  className={inputClass}
                  value={days}
                  onChange={(e) => setDays(Number(e.target.value))}
                  required
                />
              </Field>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="primary" busy={create.isPending}>
                Create blank trip
              </Button>
              <Button
                type="button"
                variant="secondary"
                busy={create.isPending}
                onClick={() => create.mutate({ source: 'sample', sampleId: 'jaipur' })}
              >
                Copy the Jaipur sample
              </Button>
            </div>
          </form>
          <Dialog.Close
            className="absolute right-3 top-3 grid size-9 place-items-center rounded-full hover:bg-white/10"
            aria-label="Close"
          >
            ✕
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Dashboard() {
  const { user, loading } = useRequireUser();
  const qc = useQueryClient();
  const router = useRouter();
  const params = useSearchParams();
  const claimed = useRef(false);
  const trips = useQuery({
    queryKey: ['trips'],
    queryFn: () => api<{ items: TripItem[] }>('/api/v1/trips'),
    enabled: !!user,
  });

  // Explicit ownership transfer of a guest sandbox: exactly once, with the token this browser holds.
  useEffect(() => {
    if (!user || claimed.current) return;
    const raw = localStorage.getItem('roamtwice-claim');
    if (!raw) return;
    claimed.current = true;
    const { draftId, claimToken } = JSON.parse(raw) as { draftId: string; claimToken: string };
    api<{ tripId: string; sandbox?: unknown }>(`/api/v1/guest-drafts/${draftId}/claim`, {
      method: 'POST',
      json: { claimToken },
    })
      .then((r) => {
        localStorage.removeItem('roamtwice-claim');
        if (r.sandbox)
          sessionStorage.setItem(`roamtwice-trip-sandbox-${r.tripId}`, JSON.stringify(r.sandbox));
        toast('Your sample is now a private trip you own.', 'ok');
        router.push(`/trips/${r.tripId}`);
      })
      .catch((e: Error) => {
        localStorage.removeItem('roamtwice-claim');
        toast(e.message, 'risk');
      });
  }, [user, router, params]);

  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'archive' | 'restore' | 'duplicate' }) =>
      action === 'duplicate'
        ? api(`/api/v1/trips/${id}/duplicate`, { method: 'POST' })
        : api(`/api/v1/trips/${id}`, { method: 'PATCH', json: { archived: action === 'archive' } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['trips'] }),
    onError: (e: Error) => toast(e.message, 'risk'),
  });

  if (loading || !user) return <Spinner label="Checking your session" />;
  const items = trips.data?.items ?? [];
  return (
    <>
      <PageTitle
        kicker={`Hi ${user.name.split(' ')[0]}`}
        title="Your trips"
        actions={<NewTripDialog />}
      />
      {trips.isLoading && <Spinner label="Loading trips" />}
      {trips.error && <ErrorNote error={trips.error} onRetry={() => trips.refetch()} />}
      {trips.data && items.length === 0 && (
        <EmptyState
          title="No trips yet"
          body="Start from the playable Jaipur sample, describe a trip in your own words, or create a blank plan."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Link
                href="/play/jaipur"
                className="tactile inline-flex h-11 items-center gap-2 rounded-pill bg-white px-4 font-semibold text-ink-950"
              >
                <Play className="size-4" /> Play the sample
              </Link>
              <Link
                href="/plan/new"
                className="tactile inline-flex h-11 items-center gap-2 rounded-pill bg-ink-700 px-4 font-semibold"
              >
                Describe a trip
              </Link>
            </div>
          }
        />
      )}
      <div className="space-y-8">
        {GROUPS.map((g) => {
          const list = items.filter(g.match);
          if (!list.length) return null;
          return (
            <section key={g.id} aria-labelledby={`g-${g.id}`}>
              <h2
                id={`g-${g.id}`}
                className="mb-3 text-xs font-semibold uppercase tracking-wider text-ink-400"
              >
                {g.label}
              </h2>
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {list.map((t) => (
                  <li key={t.id}>
                    <Card className="flex h-full flex-col gap-3">
                      <div className="flex items-start justify-between gap-2">
                        <Link
                          href={`/trips/${t.id}`}
                          className="font-display text-lg font-semibold leading-tight hover:text-saffron"
                        >
                          {t.title}
                        </Link>
                        <Badge
                          tone={
                            t.status === 'approved'
                              ? 'ok'
                              : t.status === 'active'
                                ? 'warn'
                                : 'neutral'
                          }
                        >
                          {t.status}
                        </Badge>
                      </div>
                      <p className="text-sm text-ink-300">
                        {t.startsOn
                          ? `${t.startsOn}${t.endsOn && t.endsOn !== t.startsOn ? ` → ${t.endsOn}` : ''}`
                          : 'Dates not set'}{' '}
                        · <Users className="inline size-3.5" aria-hidden /> {t.members} · you are{' '}
                        {t.role}
                      </p>
                      <div className="mt-auto flex flex-wrap gap-2">
                        <Link
                          href={`/trips/${t.id}`}
                          className="tactile inline-flex h-9 items-center gap-1.5 rounded-pill bg-ember px-3 text-sm font-semibold text-ink-950"
                        >
                          <Map className="size-4" /> {t.lastBranchId ? 'Resume' : 'Open'}
                        </Link>
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Copy className="size-4" />}
                          onClick={() => act.mutate({ id: t.id, action: 'duplicate' })}
                        >
                          Duplicate
                        </Button>
                        {(t.role === 'owner' || t.role === 'organizer') && (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<Archive className="size-4" />}
                            onClick={() =>
                              act.mutate({
                                id: t.id,
                                action: t.status === 'archived' ? 'restore' : 'archive',
                              })
                            }
                          >
                            {t.status === 'archived' ? 'Restore' : 'Archive'}
                          </Button>
                        )}
                        {t.role === 'owner' && <DeleteTrip id={t.id} title={t.title} />}
                      </div>
                    </Card>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}

export default function DashboardPage() {
  return (
    <AppShell wide>
      <Suspense>
        <Dashboard />
      </Suspense>
    </AppShell>
  );
}

/** Owner-only permanent deletion, confirmed by typing the trip title (the API checks it too). */
function DeleteTrip({ id, title }: { id: string; title: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const del = useMutation({
    mutationFn: () =>
      api(`/api/v1/trips/${id}`, { method: 'DELETE', json: { confirmTitle: typed } }),
    onSuccess: () => {
      toast(`Deleted “${title}”. Private details and shared links for it are gone.`, 'ok');
      void qc.invalidateQueries({ queryKey: ['trips'] });
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  if (!open)
    return (
      <Button
        size="sm"
        variant="ghost"
        icon={<Trash2 className="size-4" />}
        aria-label={`Delete ${title}`}
        onClick={() => setOpen(true)}
      >
        Delete
      </Button>
    );
  return (
    <form
      className="mt-1 w-full space-y-2 rounded-2xl border border-risk/40 p-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (typed === title) del.mutate();
      }}
    >
      <label className="block text-xs text-ink-300">
        Type <strong className="text-white">{title}</strong> to delete it for everyone
        <input
          className="mt-1 h-10 w-full rounded-xl border border-white/10 bg-ink-800 px-3 text-sm"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoFocus
        />
      </label>
      <div className="flex gap-2">
        <Button
          type="submit"
          size="sm"
          variant="danger"
          busy={del.isPending}
          disabled={typed !== title}
        >
          Delete forever
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
