import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import type { Db } from '@roamtwice/db';
import type { Env } from './env';
import { anonymous } from 'better-auth/plugins/anonymous';

export function createAuth(env: Env, db: Db) {
  const appUrl = env.NEXT_PUBLIC_APP_URL;
  return betterAuth({
    appName: 'RoamTwice',
    // The browser talks to /api/auth on the web origin, which proxies to this API (same-origin cookies).
    baseURL: appUrl,
    basePath: '/api/auth',
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [appUrl],
    database: prismaAdapter(db, { provider: 'postgresql' }),
    emailAndPassword: { enabled: false },
    socialProviders:
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? {
            google: {
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
              prompt: 'select_account',
            },
          }
        : {},
    account: { encryptOAuthTokens: true },
    // Only the server can create a guest session after checking an invitation. Keep guest
    // membership history if someone later signs in to a separate Google account.
    plugins: [anonymous({ disableDeleteAnonymousUser: true })],
    session: {
      expiresIn: 60 * 60 * 24 * 14,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: false },
    },
    advanced: {
      useSecureCookies: appUrl.startsWith('https://'),
      cookiePrefix: 'roamtwice',
      database: { generateId: () => crypto.randomUUID() },
      // The API sets x-forwarded-for from Fastify's trusted proxy resolution before calling the handler.
      ipAddress: { ipAddressHeaders: ['x-forwarded-for'] },
    },
    rateLimit: {
      enabled: env.NODE_ENV !== 'test',
      window: 60,
      max: 30,
      // Reading the current session is not a credential attempt; see the route limit in server.ts.
      customRules: { '/get-session': { window: 60, max: 600 } },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
