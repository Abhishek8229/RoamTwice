'use client';

import { createAuthClient } from 'better-auth/react';
import { anonymousClient } from 'better-auth/client/plugins';

export const authClient = createAuthClient({
  baseURL:
    typeof window === 'undefined'
      ? (process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000')
      : window.location.origin,
  basePath: '/api/auth',
  plugins: [anonymousClient()],
});

export const { useSession, signIn, signOut } = authClient;
