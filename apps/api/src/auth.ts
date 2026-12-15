import { betterAuth } from 'better-auth';
import { prismaAdapter } from 'better-auth/adapters/prisma';
import type { Db } from '@roamtwice/db';
import type { Env } from './env';
import type { Mailer } from './lib/mail';

export function createAuth(env: Env, db: Db, mailer: Mailer) {
  const appUrl = env.NEXT_PUBLIC_APP_URL;
  return betterAuth({
    appName: 'RoamTwice',
    // The browser talks to /api/auth on the web origin, which proxies to this API (same-origin cookies).
    baseURL: appUrl,
    basePath: '/api/auth',
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [appUrl],
    database: prismaAdapter(db, { provider: 'postgresql' }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      requireEmailVerification: env.AUTH_REQUIRE_EMAIL_VERIFICATION,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 30,
      sendResetPassword: async ({ user, url }) => {
        await mailer.send(
          user.email,
          'Reset your RoamTwice password',
          `Reset your password (valid for 30 minutes):\n${url}\n\nIf you did not ask for this, ignore this email.`,
        );
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      expiresIn: 60 * 60 * 24,
      sendVerificationEmail: async ({ user, url }) => {
        await mailer.send(
          user.email,
          'Verify your RoamTwice email',
          `Welcome to RoamTwice.\n\nConfirm your email to save trips:\n${url}\n\nThis link expires in 24 hours.`,
        );
      },
    },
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
