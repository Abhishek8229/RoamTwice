import type { APIRequestContext, BrowserContext } from '@playwright/test';

const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:58025';

/** Register through the real auth flow: sign-up → verification mail (Mailpit) → verified session in this context. */
export async function signUpVerified(
  context: BrowserContext,
  name: string,
): Promise<{ email: string }> {
  const email = `${name.toLowerCase()}-${Date.now()}-${Math.floor(Math.random() * 1e4)}@example.test`;
  const password = 'correct-horse-battery-staple';
  const req = context.request;
  const r = await req.post('/api/auth/sign-up/email', {
    data: { name, email, password },
    headers: { origin: 'http://localhost:3000' },
  });
  if (!r.ok()) throw new Error(`sign-up failed: ${r.status()} ${await r.text()}`);
  const link = await waitForLink(req, email);
  await req.get(link, { maxRedirects: 0 }).catch(() => undefined);
  const s = await req.post('/api/auth/sign-in/email', {
    data: { email, password },
    headers: { origin: 'http://localhost:3000' },
  });
  if (!s.ok()) throw new Error(`sign-in failed: ${s.status()} ${await s.text()}`);
  return { email };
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
