'use client';

import Link from 'next/link';
import { use, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { AppShell } from '@/components/AppShell';
import { Button, Card, ErrorNote, Spinner } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { useSession } from '@/lib/auth-client';

export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const router = useRouter();
  const { data: session, isPending } = useSession();
  const info = useQuery({
    queryKey: ['invite', token],
    queryFn: () =>
      api<{ tripTitle: string; role: string; expiresAt: string }>(`/api/v1/invites/${token}`),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <AppShell>
      <Card className="mx-auto max-w-md">
        {info.isLoading && <Spinner label="Checking invitation" />}
        {info.error && (
          <>
            <ErrorNote error={info.error} />
            <p className="mt-3 text-sm text-ink-300">Ask the organiser for a new link.</p>
          </>
        )}
        {info.data && (
          <>
            <p className="text-xs font-semibold uppercase tracking-wider text-saffron">
              You are invited
            </p>
            <h1 className="mt-1 font-display text-2xl font-bold">{info.data.tripTitle}</h1>
            <p className="mt-2 text-sm text-ink-300">
              Join as <strong>{info.data.role}</strong>. You can keep your budget and home area
              private; sharing your live location is always optional.
            </p>
            {error ? (
              <div className="mt-3">
                <ErrorNote error={error} />
              </div>
            ) : null}
            <div className="mt-5">
              {isPending ? (
                <Spinner />
              ) : session?.user ? (
                <Button
                  variant="primary"
                  busy={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const r = await api<{ tripId: string }>('/api/v1/invites/accept', {
                        method: 'POST',
                        json: { token },
                      });
                      router.push(`/trips/${r.tripId}`);
                    } catch (e) {
                      setError(e);
                      setBusy(false);
                    }
                  }}
                >
                  Join as {session.user.name}
                </Button>
              ) : (
                <div className="flex gap-2">
                  <Link
                    href={`/sign-up?next=/invite/${token}`}
                    className="tactile inline-flex h-11 items-center rounded-pill bg-ember px-4 font-semibold text-ink-950"
                  >
                    Create account to join
                  </Link>
                  <Link
                    href={`/sign-in?next=/invite/${token}`}
                    className="tactile inline-flex h-11 items-center rounded-pill bg-ink-700 px-4 font-semibold"
                  >
                    Sign in
                  </Link>
                </div>
              )}
            </div>
          </>
        )}
      </Card>
    </AppShell>
  );
}
