'use client';

import { use, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AppShell, Field, inputClass } from '@/components/AppShell';
import { Button, Card, ErrorNote, Spinner } from '@/components/ui/primitives';
import { api } from '@/lib/api';
import { useSession } from '@/lib/auth-client';

export default function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);
  const { data: session, isPending } = useSession();
  const info = useQuery({
    queryKey: ['invite', token],
    queryFn: () =>
      api<{ tripTitle: string; role: string; expiresAt: string }>(`/api/v1/invites/${token}`),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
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
              ) : (
                <form
                  className="space-y-3"
                  onSubmit={async (event) => {
                    event.preventDefault();
                    setBusy(true);
                    setError(null);
                    try {
                      const r = await api<{ tripId: string }>('/api/v1/invites/accept', {
                        method: 'POST',
                        json: session?.user ? { token } : { token, name: name.trim() },
                      });
                      // Reload so the newly issued HttpOnly guest cookie drives all app state.
                      window.location.assign('/trips/' + r.tripId);
                    } catch (e) {
                      setError(e);
                      setBusy(false);
                    }
                  }}
                >
                  {!session?.user && (
                    <Field
                      id="guest-name"
                      label="Your display name"
                      hint="No account or email needed."
                    >
                      <input
                        id="guest-name"
                        className={inputClass}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        required
                        maxLength={80}
                        autoComplete="name"
                      />
                    </Field>
                  )}
                  <Button
                    type="submit"
                    variant="primary"
                    busy={busy}
                    disabled={!session?.user && !name.trim()}
                  >
                    {session?.user ? 'Join as ' + session.user.name : 'Join as guest'}
                  </Button>
                </form>
              )}
            </div>
          </>
        )}
      </Card>
    </AppShell>
  );
}
