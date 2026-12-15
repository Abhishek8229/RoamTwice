import type { APIRequestContext, APIResponse, BrowserContext } from '@playwright/test';

const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:28025';

/** Register through the real auth flow: sign-up → verification mail (Mailpit) → verified session in this context. */
export async function signUpVerified(
  context: BrowserContext,
  name: string,
  fixedEmail?: string,
): Promise<{ email: string }> {
  const email =
    fixedEmail ??
    `${name.toLowerCase()}-${Date.now()}-${Math.floor(Math.random() * 1e4)}@example.test`;
  const password = 'correct-horse-battery-staple';
  const req = context.request;
  // Auth endpoints are rate limited per IP (every test runs from 127.0.0.1); wait out a 429 rather than disabling the limit.
  const r = await politely(() =>
    req.post('/api/auth/sign-up/email', {
      data: { name, email, password },
      headers: { origin: 'http://localhost:3000' },
    }),
  );
  // A fixed address (e.g. a configured moderator) may already exist from an earlier local run.
  const existing = !!fixedEmail && !r.ok() && /exist/i.test(await r.text());
  if (!r.ok() && !existing) throw new Error(`sign-up failed: ${r.status()} ${await r.text()}`);
  if (!existing) {
    // Sign-up does not reveal whether an address exists, so a fixed address may get no new mail.
    const link = await waitForLink(req, email).catch((e: Error) => {
      if (!fixedEmail) throw e;
      return null;
    });
    if (link) {
      const v = await politely(() => req.get(link, { maxRedirects: 0 }));
      if (v.status() >= 400)
        throw new Error(`verification failed: ${v.status()} ${await v.text()}`);
    }
  }
  const s = await politely(() =>
    req.post('/api/auth/sign-in/email', {
      data: { email, password },
      headers: { origin: 'http://localhost:3000' },
    }),
  );
  if (!s.ok()) throw new Error(`sign-in failed: ${s.status()} ${await s.text()}`);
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

async function waitForLink(req: APIRequestContext, email: string): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const list = await (
      await req.get(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)
    ).json();
    const id = list.messages?.[0]?.ID;
    if (id) {
      const msg = await (await req.get(`${MAILPIT}/api/v1/message/${id}`)).json();
      const m = String(msg.Text).match(/http:\/\/localhost:3000(\S+)/);
      if (m) return m[1]!;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('verification mail not received');
}

/** The verification link (path only) mailed to `email`, read from Mailpit. */
export function verificationLink(req: APIRequestContext, email: string): Promise<string> {
  return waitForLink(req, email);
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
