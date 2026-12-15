/**
 * Collaboration load test (brief section 16, performance): R rooms of N members each connect by
 * WebSocket to one trip per room, send cursor updates and commit edits; we measure how long a
 * committed revision takes to reach every other member's socket, and cursor fan-out latency.
 *
 * Needs the API (and its outbox dispatcher) running, plus Mailpit for sign-up verification:
 *   pnpm --filter @roamtwice/api exec tsx bench/collab.ts [rooms=10] [members=5] [edits=10]
 * Env: API_URL (default http://localhost:4000), WEB_ORIGIN (default http://localhost:3000),
 *      MAILPIT_URL (default http://localhost:28025). Prints JSON.
 *
 * Every request comes from one IP, so auth rate limits (60/min) pace the sign-ups: 50 users
 * take about a minute. The script waits out 429 responses instead of disabling limits.
 */
import WebSocket from 'ws';

const API = process.env.API_URL ?? 'http://localhost:4000';
const ORIGIN = process.env.WEB_ORIGIN ?? 'http://localhost:3000';
const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:28025';
const [rooms = 10, members = 5, edits = 10] = process.argv.slice(2).map(Number);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function politely(send: () => Promise<Response>): Promise<Response> {
  for (let i = 0; ; i++) {
    const r = await send();
    if (r.status !== 429 || i > 20) return r;
    const hint = Number(r.headers.get('retry-after') ?? 5);
    await sleep((Math.min(Math.max(hint, 1), 30) + 0.5) * 1000);
  }
}
const json = (cookie: string, method: string, path: string, body?: unknown) =>
  politely(() =>
    fetch(`${API}${path}`, {
      method,
      headers: {
        cookie,
        origin: ORIGIN,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }),
  );

async function signUp(name: string): Promise<string> {
  const email = `load-${name}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  const password = 'correct-horse-battery-staple';
  const up = await politely(() =>
    fetch(`${API}/api/auth/sign-up/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ name, email, password }),
    }),
  );
  if (!up.ok) throw new Error(`sign-up ${up.status} ${await up.text()}`);
  let link: string | null = null;
  for (let i = 0; i < 80 && !link; i++) {
    const list = (await (
      await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)
    ).json()) as { messages?: { ID: string }[] };
    const id = list.messages?.[0]?.ID;
    if (id) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json()) as {
        Text: string;
      };
      link = /https?:\/\/[^/\s]+(\/\S+)/.exec(msg.Text)?.[1] ?? null;
    }
    if (!link) await sleep(250);
  }
  if (!link) throw new Error('verification mail not received');
  await politely(() => fetch(`${API}${link}`, { redirect: 'manual' }));
  const inRes = await politely(() =>
    fetch(`${API}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ email, password }),
    }),
  );
  if (!inRes.ok) throw new Error(`sign-in ${inRes.status}`);
  return inRes.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
}

interface Client {
  ws: WebSocket;
  revisions: Map<number, number>;
  cursors: number[];
}
function connect(cookie: string, tripId: string, sent: Map<string, number>): Promise<Client> {
  const ws = new WebSocket(`${API.replace(/^http/, 'ws')}/ws`, {
    headers: { cookie, origin: ORIGIN },
  });
  const c: Client = { ws, revisions: new Map(), cursors: [] };
  return new Promise((resolve, reject) => {
    ws.on('open', () => ws.send(JSON.stringify({ type: 'subscribe', tripId })));
    ws.on('error', reject);
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as {
        name: string;
        revision?: number;
        payload?: { timeMs?: number };
      };
      if (m.name === 'subscribed') resolve(c);
      if (m.name === 'revision.committed' && m.revision) c.revisions.set(m.revision, Date.now());
      if (m.name === 'cursor' && m.payload?.timeMs !== undefined) {
        const t = sent.get(String(m.payload.timeMs));
        if (t) c.cursors.push(Date.now() - t);
      }
    });
  });
}

const pct = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : null;
};

async function main() {
  const t0 = Date.now();
  const cursorSent = new Map<string, number>();
  const roomsOut: { tripId: string; branchId: string; cookies: string[]; clients: Client[] }[] = [];
  for (let r = 0; r < rooms; r++) {
    const owner = await signUp(`owner${r}`);
    const trip = (await (
      await json(owner, 'POST', '/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })
    ).json()) as { tripId: string; branchId: string };
    const cookies = [owner];
    for (let m = 1; m < members; m++) {
      const cookie = await signUp(`m${r}-${m}`);
      const inv = (await (
        await json(owner, 'POST', `/api/v1/trips/${trip.tripId}/invites`, { role: 'editor' })
      ).json()) as { token: string };
      await json(cookie, 'POST', '/api/v1/invites/accept', { token: inv.token });
      cookies.push(cookie);
    }
    roomsOut.push({ ...trip, cookies, clients: [] });
  }
  const setupMs = Date.now() - t0;
  for (const room of roomsOut)
    room.clients = await Promise.all(room.cookies.map((c) => connect(c, room.tripId, cursorSent)));

  // Cursor fan-out: every member sends 20 cursor moves at ~10 Hz.
  await Promise.all(
    roomsOut.flatMap((room) =>
      room.clients.map(async (c, i) => {
        for (let k = 0; k < 20; k++) {
          const timeMs = 1_800_000_000_000 + Math.floor(Math.random() * 1e9) + i;
          cursorSent.set(String(timeMs), Date.now());
          c.ws.send(JSON.stringify({ type: 'cursor', tripId: room.tripId, timeMs }));
          await sleep(100);
        }
      }),
    ),
  );

  // Edits: rooms commit concurrently; the committer's clock starts at the request.
  const commitLatency: number[] = [];
  const fanout: number[] = [];
  await Promise.all(
    roomsOut.map(async (room) => {
      for (let e = 0; e < edits; e++) {
        const head = (await (
          await json(
            room.cookies[0]!,
            'GET',
            `/api/v1/trips/${room.tripId}/branches/${room.branchId}`,
          )
        ).json()) as { revision: { number: number } };
        const started = Date.now();
        const res = await json(
          room.cookies[0]!,
          'POST',
          `/api/v1/trips/${room.tripId}/branches/${room.branchId}/revisions`,
          {
            baseRevision: head.revision.number,
            commands: [{ type: 'plan.rename', title: `Load ${e}` }],
          },
        );
        commitLatency.push(Date.now() - started);
        const rev = head.revision.number + 1;
        if (!res.ok) continue;
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline && room.clients.slice(1).some((c) => !c.revisions.has(rev)))
          await sleep(10);
        for (const c of room.clients.slice(1)) {
          const at = c.revisions.get(rev);
          if (at) fanout.push(at - started);
        }
      }
    }),
  );
  const expected = rooms * (members - 1) * edits;
  for (const room of roomsOut) for (const c of room.clients) c.ws.close();
  const cursorLat = roomsOut.flatMap((r) => r.clients.flatMap((c) => c.cursors));
  console.log(
    JSON.stringify(
      {
        rooms,
        members,
        edits,
        sockets: rooms * members,
        setupMs,
        commitMs: { p50: pct(commitLatency, 0.5), p95: pct(commitLatency, 0.95) },
        revisionFanoutMs: {
          delivered: fanout.length,
          expected,
          p50: pct(fanout, 0.5),
          p95: pct(fanout, 0.95),
          max: pct(fanout, 1),
        },
        cursorFanoutMs: {
          delivered: cursorLat.length,
          p50: pct(cursorLat, 0.5),
          p95: pct(cursorLat, 0.95),
        },
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
