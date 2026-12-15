'use client';

import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EyeOff, X } from 'lucide-react';
import { AppShell, PageTitle } from '@/components/AppShell';
import { Badge, Button, Card, EmptyState, ErrorNote, Spinner } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, ApiError } from '@/lib/api';
import { useRequireUser } from '@/lib/useRequireUser';

interface Report {
  id: string;
  reason: string;
  details: string | null;
  createdAt: string;
  publication: { slug: string; title: string; status: string };
}

const REASON: Record<string, string> = {
  privacy: 'Private information',
  unsafe: 'Unsafe advice',
  spam: 'Spam or advertising',
  copyright: 'Copyright',
  other: 'Other',
};

/** Moderation queue for public plans (F11). Only configured moderators can see it. */
export default function ModerationPage() {
  const { user } = useRequireUser();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['moderation'],
    queryFn: () => api<{ items: Report[] }>('/api/v1/moderation/reports'),
    enabled: !!user,
    retry: false,
  });
  const decide = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'hide' | 'dismiss' }) =>
      api(`/api/v1/moderation/reports/${id}`, { method: 'POST', json: { action } }),
    onSuccess: (_r, v) => {
      toast(
        v.action === 'hide'
          ? 'Plan hidden from Explore and its public link.'
          : 'Report dismissed. The plan stays public.',
        'ok',
      );
      void qc.invalidateQueries({ queryKey: ['moderation'] });
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });

  if (!user || q.isLoading)
    return (
      <AppShell>
        <Spinner />
      </AppShell>
    );
  const forbidden = q.error instanceof ApiError && q.error.status === 404;
  return (
    <AppShell>
      <PageTitle kicker="Community" title="Reports to review" />
      {forbidden ? (
        <Card>
          <p>This page is for RoamTwice moderators.</p>
          <Link href="/explore" className="mt-2 inline-block text-saffron underline">
            Back to Explore
          </Link>
        </Card>
      ) : q.error ? (
        <ErrorNote error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.items.length ? (
        <EmptyState
          title="Nothing to review"
          body="Reports from travelers about public plans appear here, oldest first."
        />
      ) : (
        <ul className="space-y-3" aria-label="Open reports">
          {q.data.items.map((r) => (
            <li key={r.id}>
              <Card>
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs text-ink-400">
                      Reported {new Date(r.createdAt).toLocaleString('en-IN')}
                    </p>
                    <h2 className="font-display text-lg font-semibold">
                      <Link
                        href={`/p/${r.publication.slug}`}
                        className="hover:text-saffron"
                        target="_blank"
                      >
                        {r.publication.title}
                      </Link>
                    </h2>
                    <p className="mt-1 text-sm">
                      <Badge tone="warn">{REASON[r.reason] ?? r.reason}</Badge>{' '}
                      {r.publication.status !== 'published' && (
                        <Badge tone="neutral">{r.publication.status}</Badge>
                      )}
                    </p>
                    {r.details && (
                      <blockquote className="mt-2 border-l-2 border-white/20 pl-3 text-sm text-ink-200">
                        {r.details}
                      </blockquote>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="danger"
                      size="sm"
                      icon={<EyeOff className="size-4" />}
                      busy={decide.isPending && decide.variables?.id === r.id}
                      onClick={() => decide.mutate({ id: r.id, action: 'hide' })}
                    >
                      Hide plan
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<X className="size-4" />}
                      onClick={() => decide.mutate({ id: r.id, action: 'dismiss' })}
                    >
                      Dismiss
                    </Button>
                  </div>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </AppShell>
  );
}
