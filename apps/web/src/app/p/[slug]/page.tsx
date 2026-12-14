'use client';

import { use, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Bookmark, Flag, GitFork } from 'lucide-react';
import { evaluate, type PlanDocument } from '@roamtwice/domain';
import { AppShell } from '@/components/AppShell';
import { Itinerary } from '@/components/sim/Itinerary';
import { Badge, Button, Card, ErrorNote, Spinner } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, ApiError } from '@/lib/api';
import { useSession } from '@/lib/auth-client';

interface PublicPlan {
  slug: string;
  title: string;
  region: string;
  season: string;
  priceBand: string;
  durationDays: number;
  interests: string[];
  snapshot: PlanDocument;
  bookmarked: boolean;
  publishedAt: string;
}

export default function PublicPlanPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const router = useRouter();
  const { data: session } = useSession();
  const q = useQuery({
    queryKey: ['public', slug],
    queryFn: () => api<PublicPlan>(`/api/v1/public/plans/${slug}`),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const result = useMemo(
    () => (q.data ? evaluate(q.data.snapshot, { budgets: {} }) : null),
    [q.data],
  );
  const requireSignIn = () => router.push(`/sign-in?next=/p/${slug}`);

  return (
    <AppShell>
      {q.isLoading && <Spinner />}
      {q.error && (
        <Card>
          <ErrorNote error={q.error} />
          {q.error instanceof ApiError && q.error.status === 410 && (
            <p className="mt-2 text-sm text-ink-300">
              The traveler unpublished this plan or the link expired. Copies others already
              downloaded are outside our control.
            </p>
          )}
        </Card>
      )}
      {q.data && result && (
        <>
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-saffron">
                Shared plan · {q.data.region}
              </p>
              <h1 className="font-display text-4xl font-bold">{q.data.title}</h1>
              <p className="mt-1 text-sm text-ink-300">
                {q.data.durationDays} days · {q.data.season} · published{' '}
                {new Date(q.data.publishedAt).toLocaleDateString('en-IN')}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {q.data.interests.map((i) => (
                  <Badge key={i}>{i}</Badge>
                ))}
                <Badge tone="warn">Facts not re-checked — verify before booking</Badge>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                icon={<GitFork className="size-4" />}
                busy={busy}
                onClick={async () => {
                  if (!session?.user) return requireSignIn();
                  setBusy(true);
                  try {
                    const r = await api<{ tripId: string }>(`/api/v1/public/plans/${slug}/fork`, {
                      method: 'POST',
                    });
                    toast(
                      'Forked into a new private plan. Re-check dates, prices and your origin.',
                      'ok',
                    );
                    router.push(`/trips/${r.tripId}`);
                  } catch (e) {
                    toast((e as Error).message, 'risk');
                    setBusy(false);
                  }
                }}
              >
                Use as my starting point
              </Button>
              <Button
                variant="secondary"
                icon={<Bookmark className="size-4" />}
                aria-pressed={q.data.bookmarked}
                onClick={async () => {
                  if (!session?.user) return requireSignIn();
                  await api(`/api/v1/public/plans/${slug}/bookmark`, {
                    method: q.data!.bookmarked ? 'DELETE' : 'POST',
                  });
                  void q.refetch();
                }}
              >
                {q.data.bookmarked ? 'Saved' : 'Save'}
              </Button>
              <Button
                variant="ghost"
                icon={<Flag className="size-4" />}
                onClick={async () => {
                  if (!session?.user) return requireSignIn();
                  const reason = window.prompt(
                    'Why are you reporting this plan? (spam, unsafe, privacy, copyright, other)',
                    'privacy',
                  );
                  if (!reason) return;
                  const r = ['spam', 'unsafe', 'privacy', 'copyright'].includes(reason)
                    ? reason
                    : 'other';
                  await api(`/api/v1/public/plans/${slug}/report`, {
                    method: 'POST',
                    json: { reason: r, details: reason },
                  });
                  toast('Thanks — a moderator will review it.', 'ok');
                }}
              >
                Report
              </Button>
            </div>
          </div>
          <Card>
            <Itinerary
              plan={q.data.snapshot}
              result={result}
              selectedEventId={null}
              locks={[]}
              onSelect={() => undefined}
            />
          </Card>
          <p className="mt-3 text-xs text-ink-400">
            Shared without budgets, home locations, booking references, names, comments or photos.
          </p>
        </>
      )}
    </AppShell>
  );
}
