import type { APIRequestContext, APIResponse, BrowserContext } from '@playwright/test';
import { googleCallback } from '../../api/test/google-oauth-fixture.mjs';

const ORIGIN = new URL(process.env.E2E_BASE_URL ?? 'http://localhost:3000').origin;

/** Authenticate via the real OAuth flow backed by the isolated test provider. */
export async function signUpVerified(
  context: BrowserContext,
  name: string,
  fixedEmail?: string,
): Promise<{ email: string }> {
  const email =
    fixedEmail ??
    name.toLowerCase() + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e4) + '@example.test';
  const req = context.request;
  // Auth endpoints are rate limited per IP. Honor the retry hint instead of removing the limit.
  const r = await politely(() =>
    req.post('/api/auth/sign-in/social', {
      data: { provider: 'google', callbackURL: '/dashboard', disableRedirect: true },
      headers: { origin: ORIGIN },
    }),
  );
  if (!r.ok()) throw new Error('Google initiation failed: ' + r.status() + ' ' + (await r.text()));
  const callback = googleCallback((await r.json()).url, { email, name });
  const s = await politely(() => req.get(callback.pathname + callback.search, { maxRedirects: 0 }));
  if (
    s.status() !== 302 ||
    new URL(s.headers().location ?? '/', ORIGIN).href !== ORIGIN + '/dashboard'
  )
    throw new Error(
      'OAuth callback did not reach dashboard: ' + s.status() + ' ' + s.headers().location,
    );
  const session = await req.get('/api/auth/get-session');
  if (!(await session.json())?.user?.id) throw new Error('No Google session cookie was issued');
  return { email };
}

/** Retry a request that was rate limited, honouring the server's retry hint. */
export async function politely(send: () => Promise<APIResponse>): Promise<APIResponse> {
  for (let i = 0; ; i++) {
    const r = await send();
    if (r.status() !== 429 || i >= 6) return r;
    const hint = Number(r.headers()['x-retry-after'] ?? r.headers()['retry-after'] ?? 5);
    await new Promise((res) => setTimeout(res, (Math.min(Math.max(hint, 1), 30) + 0.5) * 1000));
  }
}

/** Copy the Jaipur sample into a new trip owned by the context's signed-in user. */
export async function createSampleTrip(
  req: APIRequestContext,
): Promise<{ tripId: string; branchId: string }> {
  const r = await req.post('/api/v1/trips', { data: { source: 'sample', sampleId: 'jaipur' } });
  if (!r.ok()) throw new Error(`create trip failed: ${r.status()} ${await r.text()}`);
  return r.json();
}

/** Invite a member with `role` from the owner's context and accept it from the member's context. */
export async function joinWithRole(
  owner: APIRequestContext,
  member: APIRequestContext,
  tripId: string,
  role: 'organizer' | 'editor' | 'viewer',
): Promise<void> {
  const inv = await owner.post(`/api/v1/trips/${tripId}/invites`, { data: { role } });
  if (!inv.ok()) throw new Error(`invite failed: ${inv.status()} ${await inv.text()}`);
  const { token } = (await inv.json()) as { token: string };
  const acc = await politely(() => member.post('/api/v1/invites/accept', { data: { token } }));
  if (!acc.ok()) throw new Error(`accept failed: ${acc.status()} ${await acc.text()}`);
}
