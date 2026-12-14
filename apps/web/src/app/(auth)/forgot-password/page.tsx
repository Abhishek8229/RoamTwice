'use client';

import { Suspense, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { AppShell, Field, inputClass } from '@/components/AppShell';
import { Button, Card } from '@/components/ui/primitives';
import { authClient } from '@/lib/auth-client';

function Forms() {
  const params = useSearchParams();
  const token = params.get('token');
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'error'>('idle');
  const [msg, setMsg] = useState('');

  if (token) {
    return (
      <Card className="mx-auto max-w-md">
        <h1 className="font-display text-2xl font-bold">Choose a new password</h1>
        <form
          className="mt-5 space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setState('busy');
            const r = await authClient.resetPassword({ newPassword: password, token });
            if (r.error) {
              setState('error');
              setMsg(r.error.message ?? 'This link has expired. Request a new one.');
            } else router.push('/sign-in');
          }}
        >
          <Field
            id="pw"
            label="New password"
            hint="At least 10 characters. Other sessions will be signed out."
          >
            <input
              id="pw"
              type="password"
              className={inputClass}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              minLength={10}
              required
              autoComplete="new-password"
            />
          </Field>
          {state === 'error' && (
            <p role="alert" className="text-sm text-[#ffb3a8]">
              {msg}
            </p>
          )}
          <Button type="submit" variant="primary" className="w-full" busy={state === 'busy'}>
            Save password
          </Button>
        </form>
      </Card>
    );
  }
  return (
    <Card className="mx-auto max-w-md">
      <h1 className="font-display text-2xl font-bold">Reset your password</h1>
      {state === 'sent' ? (
        <p className="mt-3 text-sm text-ink-200">
          If an account exists for {email}, a reset link is on its way. It is valid for 30 minutes.
        </p>
      ) : (
        <form
          className="mt-5 space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setState('busy');
            await authClient.requestPasswordReset({ email, redirectTo: '/forgot-password' });
            setState('sent');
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
          <Button type="submit" variant="primary" className="w-full" busy={state === 'busy'}>
            Send reset link
          </Button>
        </form>
      )}
    </Card>
  );
}

export default function ForgotPasswordPage() {
  return (
    <AppShell>
      <Suspense>
        <Forms />
      </Suspense>
    </AppShell>
  );
}
