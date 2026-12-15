'use client';

import Link from 'next/link';
import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AppShell, Field, inputClass } from '@/components/AppShell';
import { Button, Card } from '@/components/ui/primitives';
import { authClient, signIn } from '@/lib/auth-client';

function SignInForm() {
  const params = useSearchParams();
  const router = useRouter();
  const claim = params.get('claim');
  const next = params.get('next');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resent, setResent] = useState(false);
  const [unverified, setUnverified] = useState(false);

  return (
    <Card className="mx-auto max-w-md">
      <h1 className="font-display text-2xl font-bold">Welcome back</h1>
      <form
        className="mt-5 space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          const r = await signIn.email({ email, password });
          setBusy(false);
          if (r.error) {
            setUnverified(r.error.status === 403);
            setError(
              r.error.status === 403
                ? 'Please verify your email first — check your inbox.'
                : (r.error.message ?? 'Sign-in failed'),
            );
            return;
          }
          const safeNext = next && next.startsWith('/') && !next.startsWith('//') ? next : null;
          router.push(claim ? `/dashboard?claim=${claim}` : (safeNext ?? '/dashboard'));
        }}
      >
        <Field id="email" label="Email">
          <input
            id="email"
            type="email"
            className={inputClass}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            autoComplete="email"
          />
        </Field>
        <Field id="password" label="Password">
          <input
            id="password"
            type="password"
            className={inputClass}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoComplete="current-password"
          />
        </Field>
        {error && (
          <p role="alert" className="text-sm font-semibold text-[#ffb3a8]">
            {error}
          </p>
        )}
        {unverified && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={resent}
            onClick={async () => {
              await authClient.sendVerificationEmail({ email, callbackURL: '/dashboard' });
              setResent(true);
            }}
          >
            {resent ? 'Verification email sent' : 'Resend verification email'}
          </Button>
        )}
        <Button type="submit" variant="primary" className="w-full" busy={busy}>
          Sign in
        </Button>
      </form>
      <div className="mt-4 flex justify-between text-sm">
        <Link className="text-ink-300 underline-offset-4 hover:underline" href="/forgot-password">
          Forgot password?
        </Link>
        <Link
          className="font-semibold text-saffron underline-offset-4 hover:underline"
          href={claim ? `/sign-up?claim=${claim}` : '/sign-up'}
        >
          Create account
        </Link>
      </div>
    </Card>
  );
}

export default function SignInPage() {
  return (
    <AppShell>
      <Suspense>
        <SignInForm />
      </Suspense>
    </AppShell>
  );
}
