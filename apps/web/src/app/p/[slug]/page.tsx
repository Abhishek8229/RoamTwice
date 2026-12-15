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
  const [forking, setForking] = useState(false);
  const [reporting, setReporting] = useState(false);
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
                aria-expanded={forking}
                onClick={() => {
                  if (!session?.user) return requireSignIn();
                  setForking((v) => !v);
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
                aria-expanded={reporting}
                onClick={() => {
                  if (!session?.user) return requireSignIn();
                  setReporting((v) => !v);
                }}
              >
                Report
              </Button>
            </div>
          </div>
          {forking && (
            <ForkForm
              slug={slug}
              firstDate={q.data.snapshot.days[0]?.date ?? null}
              currency={q.data.snapshot.currency}
              onCancel={() => setForking(false)}
              onDone={(tripId) => router.push(`/trips/${tripId}`)}
            />
          )}
          {reporting && <ReportForm slug={slug} onDone={() => setReporting(false)} />}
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

/**
 * F11 fork: the copy becomes a new private plan on the forker's own dates, with their own origin
 * and budget (saved privately). The engine then re-checks hours and connections on those dates.
 */
function ForkForm({
  slug,
  firstDate,
  currency,
  onCancel,
  onDone,
}: {
  slug: string;
  firstDate: string | null;
  currency: string;
  onCancel: () => void;
  onDone: (tripId: string) => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [startDate, setStartDate] = useState(firstDate && firstDate >= today ? firstDate : '');
  const [origin, setOrigin] = useState('');
  const [budget, setBudget] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Card className="mb-4">
      <form
        aria-label="Copy this plan"
        className="space-y-3 text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const r = await api<{
              tripId: string;
              dates: { from: string | null; to: string | null };
              issues: number;
            }>(`/api/v1/public/plans/${slug}/fork`, {
              method: 'POST',
              json: startDate ? { startDate } : {},
            });
            const budgetMinor = budget
              ? Math.round(Number(budget.replace(/[^\d.]/g, '')) * 100)
              : 0;
            if (origin.trim() || budgetMinor)
              await api(`/api/v1/trips/${r.tripId}/me/private`, {
                method: 'PUT',
                json: {
                  ...(origin.trim() ? { origin: origin.trim() } : {}),
                  ...(budgetMinor ? { budgetMinor, currency } : {}),
                },
              });
            toast(
              `Copied as your private plan for ${r.dates.from ?? 'the same dates'}${r.dates.to && r.dates.to !== r.dates.from ? ` to ${r.dates.to}` : ''}. ${r.issues ? `${r.issues} check(s) need a look on these dates.` : 'No conflicts found on these dates.'} Prices are estimates until you re-check them.`,
              r.issues ? 'info' : 'ok',
            );
            onDone(r.tripId);
          } catch (err) {
            toast((err as Error).message, 'risk');
            setBusy(false);
          }
        }}
      >
        <p className="font-semibold">Make it yours</p>
        <p className="text-xs text-ink-300">
          You get a private copy with only the itinerary. Nobody from the original trip is added,
          and their comments, bookings and budgets are not copied.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="text-xs text-ink-300">Your first day</span>
            <input
              type="date"
              min={today}
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="mt-1 h-11 w-full rounded-2xl border border-white/10 bg-ink-800 px-3"
            />
          </label>
          <label className="block">
            <span className="text-xs text-ink-300">Where you start from (private)</span>
            <input
              value={origin}
              maxLength={200}
              onChange={(e) => setOrigin(e.target.value)}
              placeholder="Pune"
              className="mt-1 h-11 w-full rounded-2xl border border-white/10 bg-ink-800 px-3"
            />
          </label>
          <label className="block">
            <span className="text-xs text-ink-300">Most you can spend (private, optional)</span>
            <input
              inputMode="numeric"
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
              placeholder="₹ 12000"
              className="mt-1 h-11 w-full rounded-2xl border border-white/10 bg-ink-800 px-3"
            />
          </label>
        </div>
        <div className="flex gap-2">
          <Button type="submit" variant="primary" size="sm" busy={busy}>
            Copy to my trips
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

const REPORT_REASONS = [
  ['privacy', 'It shows private information'],
  ['unsafe', 'It gives unsafe advice'],
  ['spam', 'Spam or advertising'],
  ['copyright', 'It copies someone else’s work'],
  ['other', 'Something else'],
] as const;

function ReportForm({ slug, onDone }: { slug: string; onDone: () => void }) {
  const [reason, setReason] = useState<(typeof REPORT_REASONS)[number][0]>('privacy');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Card className="mb-4">
      <form
        aria-label="Report this plan"
        className="space-y-3 text-sm"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api(`/api/v1/public/plans/${slug}/report`, {
              method: 'POST',
              json: { reason, ...(details.trim() ? { details: details.trim() } : {}) },
            });
            toast('Thanks. A moderator will review it.', 'ok');
            onDone();
          } catch (err) {
            toast((err as Error).message, 'risk');
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset>
          <legend className="font-semibold">What is wrong with this plan?</legend>
          <div className="mt-2 space-y-1">
            {REPORT_REASONS.map(([id, label]) => (
              <label key={id} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="report-reason"
                  checked={reason === id}
                  onChange={() => setReason(id)}
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="block">
          <span className="text-xs text-ink-300">Details (optional)</span>
          <textarea
            className="mt-1 min-h-20 w-full rounded-2xl border border-white/10 bg-ink-800 p-3"
            maxLength={1000}
            value={details}
            onChange={(e) => setDetails(e.target.value)}
          />
        </label>
        <div className="flex gap-2">
          <Button type="submit" variant="primary" size="sm" busy={busy}>
            Send report
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}
