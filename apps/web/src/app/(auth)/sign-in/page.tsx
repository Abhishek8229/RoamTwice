'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AppShell } from '@/components/AppShell';
import { Button, Card } from '@/components/ui/primitives';
import { signIn } from '@/lib/auth-client';

function callbackPath(next: string | null, claim: string | null): string {
  if (claim && /^[0-9a-f-]{36}$/i.test(claim)) return '/dashboard?claim=' + claim;
  if (
    !next ||
    !next.startsWith('/') ||
    next.includes('\\') ||
    [...next].some((ch) => ch.charCodeAt(0) <= 32)
  )
    return '/dashboard';
  try {
    const origin = 'https://roamtwice.invalid';
    const url = new URL(next, origin);
    return url.origin === origin ? url.pathname + url.search + url.hash : '/dashboard';
  } catch {
    return '/dashboard';
  }
}

function GoogleSignIn() {
  const params = useSearchParams();
  const claim = params.get('claim');
  const next = params.get('next');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    params.has('error') ? 'Google sign-in did not finish. Please try again.' : null,
  );
  const retry = new URLSearchParams();
  if (claim) retry.set('claim', claim);
  if (next) retry.set('next', next);

  return (
    <Card className="mx-auto max-w-md">
      <h1 className="font-display text-2xl font-bold">Sign in to RoamTwice</h1>
      <p className="mt-2 text-sm text-ink-300">
        {claim
          ? 'Continue with Google to save the sample as your own private trip.'
          : 'Use your Google account to create and manage trips. Invited travelers can join without an account.'}
      </p>
      {error && (
        <p role="alert" className="mt-4 text-sm font-semibold text-[#ffb3a8]">
          {error}
        </p>
      )}
      <Button
        type="button"
        variant="primary"
        className="mt-5 w-full"
        busy={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            const r = await signIn.social({
              provider: 'google',
              callbackURL: callbackPath(next, claim),
              errorCallbackURL: '/sign-in?' + retry.toString(),
            });
            if (r.error) setError(r.error.message ?? 'Google sign-in could not start.');
          } catch {
            setError('Google sign-in could not start. Please try again.');
          } finally {
            setBusy(false);
          }
        }}
      >
        Continue with Google
      </Button>
    </Card>
  );
}

export default function SignInPage() {
  return (
    <AppShell>
      <Suspense>
        <GoogleSignIn />
      </Suspense>
    </AppShell>
  );
}
