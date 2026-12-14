'use client';

import Link from 'next/link';
import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { MailCheck } from 'lucide-react';
import { AppShell, Field, inputClass } from '@/components/AppShell';
import { Button, Card } from '@/components/ui/primitives';
import { signUp } from '@/lib/auth-client';

function SignUpForm() {
  const params = useSearchParams();
  const claim = params.get('claim');
  const nextRaw = params.get('next');
  const next = nextRaw && nextRaw.startsWith('/') && !nextRaw.startsWith('//') ? nextRaw : null;
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  if (sent) {
    return (
      <Card className="mx-auto max-w-md text-center">
        <MailCheck className="mx-auto size-10 text-mint" aria-hidden />
        <h1 className="mt-3 font-display text-2xl font-bold">Check your email</h1>
        <p className="mt-2 text-sm text-ink-300">
          We sent a verification link to {email}. Open it to finish creating your account
          {claim ? ' — your sample trip will be waiting as a private draft' : ''}.
        </p>
        <p className="mt-4 text-xs text-ink-400">
          Local development: open Mailpit at http://localhost:58025.
        </p>
      </Card>
    );
  }
  return (
    <Card className="mx-auto max-w-md">
      <h1 className="font-display text-2xl font-bold">Create your account</h1>
      <p className="mt-1 text-sm text-ink-300">
        {claim
          ? 'Save the sample as your own private trip.'
          : 'Save trips, invite friends and travel with an offline plan.'}
      </p>
      <form
        className="mt-5 space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          const r = await signUp.email({
            name,
            email,
            password,
            callbackURL: claim ? `/dashboard?claim=${claim}` : (next ?? '/dashboard?welcome=1'),
          });
          setBusy(false);
          if (r.error) setError(r.error.message ?? 'Could not create the account');
          else setSent(true);
        }}
      >
        <Field id="name" label="Your name" hint="Shown to people you travel with.">
          <input
            id="name"
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={80}
            autoComplete="name"
          />
        </Field>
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
        <Field id="password" label="Password" hint="At least 10 characters.">
          <input
            id="password"
            type="password"
            className={inputClass}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={10}
            maxLength={128}
            autoComplete="new-password"
          />
        </Field>
        {error && (
          <p role="alert" className="text-sm font-semibold text-[#ffb3a8]">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" className="w-full" busy={busy}>
          Create account
        </Button>
      </form>
      <p className="mt-4 text-center text-sm text-ink-300">
        Already have an account?{' '}
        <Link
          className="font-semibold text-saffron underline-offset-4 hover:underline"
          href={claim ? `/sign-in?claim=${claim}` : '/sign-in'}
        >
          Sign in
        </Link>
      </p>
    </Card>
  );
}

export default function SignUpPage() {
  return (
    <AppShell>
      <Suspense>
        <SignUpForm />
      </Suspense>
    </AppShell>
  );
}
