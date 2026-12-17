import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { as, fixtureSignIn, startHarness, user, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h?.close();
});

const DISTINCT_BUDGET = 731_337_00; // seeded private ceiling; must never leak

describe('identity and isolation (stage 4)', () => {
  it('rejects anonymous access and hides other people’s trips', async () => {
    expect((await as(h, null).get('/api/v1/trips')).status).toBe(401);
    const alice = await user(h, 'Alice');
    const bob = await user(h, 'Bob');
    const t = await as(h, alice).post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' });
    expect(t.status).toBe(201);
    const r = await as(h, bob).get(`/api/v1/trips/${t.body.tripId}`);
    expect(r.status).toBe(404);
    // Guessing a branch/revision ID does not help either.
    expect(
      (await as(h, bob).get(`/api/v1/trips/${t.body.tripId}/branches/${t.body.branchId}`)).status,
    ).toBe(404);
    expect(
      (
        await as(h, bob).post(
          `/api/v1/trips/${t.body.tripId}/branches/${t.body.branchId}/revisions`,
          { baseRevision: 1, commands: [{ type: 'plan.rename', title: 'hijack' }] },
        )
      ).status,
    ).toBe(404);
  });

  it('limits credential attempts per address but not session reads from a shared network', async () => {
    const reads = [];
    for (let i = 0; i < 80; i++)
      reads.push(
        (
          await h.app.inject({
            method: 'GET',
            url: '/api/auth/get-session',
            remoteAddress: '10.9.9.1',
          })
        ).statusCode,
      );
    expect(reads.filter((s) => s === 429)).toHaveLength(0);
    const tries = [];
    for (let i = 0; i < 65; i++)
      tries.push(
        (
          await h.app.inject({
            method: 'POST',
            url: '/api/auth/sign-in/social',
            remoteAddress: '10.9.9.2',
            headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
            payload: { provider: 'not-google' },
          })
        ).statusCode,
      );
    expect(tries.filter((s) => s === 429).length).toBeGreaterThan(0);
  });
  it('accepts Google sessions and does not expose legacy or anonymous sign-in endpoints', async () => {
    const u = await user(h, 'OAuth owner');
    expect((await as(h, u).get('/api/v1/me')).body.user).toMatchObject({
      id: u.id,
      email: u.email,
      emailVerified: true,
      isAnonymous: false,
    });
    const accounts = await h.db.account.findMany({ where: { userId: u.id } });
    expect(accounts.map((a) => a.providerId)).toEqual(['google']);
    expect(accounts[0]?.accessToken).not.toBe('fixture-oauth-access-token');
    const headers = { origin: 'http://localhost:3000', 'content-type': 'application/json' };
    for (const path of [
      '/sign-up/email',
      '/sign-in/email',
      '/request-password-reset',
      '/reset-password',
      '/send-verification-email',
      '/sign-in/anonymous',
    ]) {
      expect(
        (
          await h.app.inject({
            method: 'POST',
            url: '/api/auth' + path,
            payload: {},
            headers,
          })
        ).statusCode,
      ).toBe(404);
    }
    expect((await h.app.inject({ method: 'GET', url: '/api/auth/verify-email' })).statusCode).toBe(
      404,
    );
  });

  it('retains the existing owner and trip when the verified Google email matches', async () => {
    const email = 'legacy-owner@example.test';
    const legacy = await h.db.user.create({
      data: { id: 'verified-legacy-owner', email, emailVerified: true, name: 'Legacy owner' },
    });
    const session = await fixtureSignIn(h, { email, name: 'Google owner', ip: '10.80.10.10' });
    expect(session.id).toBe(legacy.id);
    const owner = as(h, session);
    const trip = await owner.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' });
    expect(trip.status).toBe(201);
    const again = await fixtureSignIn(h, { email, name: 'Google owner', ip: '10.80.10.11' });
    expect(again.id).toBe(legacy.id);
    expect((await as(h, again).get('/api/v1/trips/' + trip.body.tripId)).status).toBe(200);
    expect(await h.db.account.count({ where: { userId: legacy.id, providerId: 'google' } })).toBe(
      1,
    );
  });

  it('returns to the sign-in page without a session when Google access is denied', async () => {
    const origin = 'http://localhost:3000';
    const start = await h.app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/social',
      headers: { origin, 'content-type': 'application/json' },
      payload: { provider: 'google', errorCallbackURL: '/sign-in', disableRedirect: true },
    });
    expect(start.statusCode).toBe(200);
    const authorization = new URL(start.json().url);
    const callback = new URL(authorization.searchParams.get('redirect_uri')!);
    callback.searchParams.set('state', authorization.searchParams.get('state')!);
    callback.searchParams.set('error', 'access_denied');
    const xs = ([] as string[]).concat(start.headers['set-cookie'] ?? []);
    const before = await h.db.session.count();
    const result = await h.app.inject({
      method: 'GET',
      url: callback.pathname + callback.search,
      headers: { cookie: xs.map((value) => value.split(';')[0]).join('; ') },
    });
    expect(result.statusCode).toBe(302);
    const redirect = new URL(String(result.headers.location), origin);
    expect(redirect.pathname).toBe('/sign-in');
    expect(redirect.searchParams.get('error')).toBe('access_denied');
    expect(await h.db.session.count()).toBe(before);
  });

  it('lets an invited guest join without email, and keeps the session out of other trips', async () => {
    const host = as(h, await user(h, 'Guest host'));
    const trip = (await host.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const other = (await host.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const invite = (
      await host.post('/api/v1/trips/' + trip.tripId + '/invites', { role: 'editor' })
    ).body;
    const origin = 'http://localhost:3000';
    const go = (token: string, name: string) =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/invites/accept',
        headers: { origin, 'content-type': 'application/json' },
        payload: { token, name },
      });
    const guestsBefore = await h.db.user.count({ where: { isAnonymous: true } });
    const invalid = await go('invalid-token-for-this-test', 'Visitor');
    expect(invalid.statusCode).toBe(404);
    expect(invalid.headers['set-cookie']).toBeUndefined();
    expect(await h.db.user.count({ where: { isAnonymous: true } })).toBe(guestsBefore);
    const accepted = await go(invite.token, 'Visitor');
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toMatchObject({ joined: true, tripId: trip.tripId });
    const cookies = ([] as string[]).concat(accepted.headers['set-cookie'] ?? []);
    expect(
      cookies.some((value) => value.includes('session_token=') && /httponly/i.test(value)),
    ).toBe(true);
    const guest = as(h, { cookie: cookies.map((value) => value.split(';')[0]).join('; ') });
    expect((await guest.get('/api/v1/me')).body.user).toMatchObject({
      name: 'Visitor',
      isAnonymous: true,
      emailVerified: false,
    });
    expect((await guest.get('/api/v1/trips/' + trip.tripId)).body.me.role).toBe('editor');
    expect((await guest.get('/api/v1/trips/' + other.tripId)).status).toBe(404);
    expect(
      (await guest.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).status,
    ).toBe(403);
    expect(
      (await guest.post('/api/v1/trips/' + trip.tripId + '/invites', { role: 'editor' })).status,
    ).toBe(403);
    const consumed = await go(invite.token, 'Another guest');
    expect(consumed.statusCode).toBe(410);
    expect(consumed.headers['set-cookie']).toBeUndefined();
    expect(await h.db.user.count({ where: { isAnonymous: true } })).toBe(guestsBefore + 1);
  });

  it('claims a guest draft exactly once', async () => {
    const carol = await user(h, 'Carol');
    const doc = (await import('@roamtwice/fixtures')).JAIPUR_PLAN;
    const d = await as(h, null).post('/api/v1/guest-drafts', {
      document: doc,
      sandbox: { scenario: [{ type: 'day.delay', dayId: 'sunday', minutes: 90 }] },
    });
    expect(d.status).toBe(201);
    const c1 = await as(h, carol).post(`/api/v1/guest-drafts/${d.body.draftId}/claim`, {
      claimToken: d.body.claimToken,
    });
    expect(c1.status).toBe(201);
    expect(c1.body.sandbox.scenario[0].minutes).toBe(90);
    const again = await as(h, carol).post(`/api/v1/guest-drafts/${d.body.draftId}/claim`, {
      claimToken: d.body.claimToken,
    });
    expect(again.body.alreadyClaimed).toBe(true);
    const dave = await user(h, 'Dave');
    expect(
      (
        await as(h, dave).post(`/api/v1/guest-drafts/${d.body.draftId}/claim`, {
          claimToken: d.body.claimToken,
        })
      ).status,
    ).toBe(410);
    expect(
      (
        await as(h, dave).post(`/api/v1/guest-drafts/${d.body.draftId}/claim`, {
          claimToken: 'x'.repeat(30),
        })
      ).status,
    ).toBe(404);
  });
});

describe('profile defaults (F08)', () => {
  it('turns saved preferences into explicit constraints on new trips and when joining', async () => {
    const pia = await user(h, 'Pia');
    const p = as(h, pia);
    expect(
      (
        await p.patch('/api/v1/me/profile', {
          preferences: {
            maxWalkMinPerDay: 45,
            maxContinuousSittingMin: 120,
            restMinPerDay: 75,
            avoidOvernight: ['bus'],
          },
        })
      ).status,
    ).toBe(200);
    const blank = (
      await p.post('/api/v1/trips', {
        source: 'blank',
        title: 'Hills',
        startDate: '2026-11-06',
        days: 2,
        zone: 'Asia/Kolkata',
        currency: 'INR',
      })
    ).body;
    const doc = (await p.get(`/api/v1/trips/${blank.tripId}/branches/${blank.branchId}`)).body
      .document;
    expect(doc.travelers[0]).toMatchObject({
      name: 'Pia',
      maxWalkMinPerDay: 45,
      maxContinuousSittingMin: 120,
      restMinPerDay: 75,
      avoidOvernight: ['bus'],
    });
    // Generated itineraries keep the planner's daily free time as a rest stop.
    const gen = (
      await p.post('/api/v1/itineraries/generate', {
        destinationId: 'rishikesh',
        startDate: '2027-03-05',
        days: 2,
        styles: ['balanced'],
      })
    ).body;
    const rests = gen.alternatives[0].plan.events.filter(
      (e: { kind: string }) => e.kind === 'rest',
    );
    expect(rests.length).toBeGreaterThan(0);
    expect(rests.every((e: { durationMin: number }) => e.durationMin === 75)).toBe(true);
    // Joining someone else's trip carries the same defaults onto the new traveler.
    const host = await user(h, 'Host');
    const t = (await as(h, host).post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' }))
      .body;
    const inv = await as(h, host).post(`/api/v1/trips/${t.tripId}/invites`, { role: 'editor' });
    const joined = (await p.post('/api/v1/invites/accept', { token: inv.body.token })).body;
    const head = (await as(h, host).get(`/api/v1/trips/${t.tripId}/branches/${t.branchId}`)).body;
    const me = head.document.travelers.find((x: { id: string }) => x.id === joined.travelerId);
    expect(me).toMatchObject({ maxWalkMinPerDay: 45, avoidOvernight: ['bus'] });
  });
});
describe('post-trip learning (F08)', () => {
  it('proposes evidence-backed updates, saves only accepted ones and remembers declines', async () => {
    const lea = await user(h, 'Lea');
    const api = as(h, lea);
    const t = (await api.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const at = '2027-02-14T05:10:00.000Z';
    const cmd = (type: string, eventId: string, minutes?: number) => ({
      type,
      clientId: `${type}-${eventId}`.slice(0, 60),
      payload: { eventId, observedAt: at, ...(minutes ? { minutes } : {}) },
    });
    const sync = await api.post(`/api/v1/trips/${t.tripId}/sync`, {
      commands: [
        cmd('actual.checkin', 'sat-amber'),
        cmd('actual.checkin', 'sat-sunset'),
        cmd('actual.skip', 'johari-bazaar'),
        cmd('actual.skip', 'rooftop-cafe'),
        cmd('actual.delay', 'sat-lunch', 30),
        cmd('actual.delay', 'hawa-mahal', 45),
      ],
    });
    expect(sync.body.receipts.every((r: { result: string }) => r.result === 'applied')).toBe(true);
    const learned = await api.post(`/api/v1/trips/${t.tripId}/me/learn`, {});
    const byField = Object.fromEntries(
      learned.body.suggestions.map((s: { field: string; value: unknown }) => [s.field, s]),
    );
    expect(byField.pace.value).toBe('relaxed');
    expect(byField.pace.reason).toContain('2 of 6'); // delayed stops count as recorded;
    expect(byField.restMinPerDay.value).toBe(45);
    // Nothing is saved until the traveler decides.
    expect((await api.get('/api/v1/me')).body.profile.preferences).toEqual({});

    await api.post(`/api/v1/me/profile/suggestions/${byField.pace.id}`, { decision: 'decline' });
    await api.post(`/api/v1/me/profile/suggestions/${byField.restMinPerDay.id}`, {
      decision: 'accept',
    });
    const me = (await api.get('/api/v1/me')).body.profile;
    expect(me.preferences).toEqual({ restMinPerDay: 45 });
    // Re-running the review does not re-propose what was declined.
    const again = await api.post(`/api/v1/trips/${t.tripId}/me/learn`, {});
    expect(again.body.suggestions.map((s: { field: string }) => s.field)).not.toContain('pace');

    // Opting out stops learning and drops pending suggestions.
    await api.patch('/api/v1/me/profile', { personalization: false });
    const off = await api.post(`/api/v1/trips/${t.tripId}/me/learn`, {});
    expect(off.body).toEqual({ personalization: false, suggestions: [] });
    expect((await api.get('/api/v1/me')).body.profile.suggestions).toEqual([]);
  });
});
describe('optional intake model (F01)', () => {
  const mock = (reply: () => Promise<string>) => ({
    provider: 'mock',
    modelId: 'mock-1',
    model: new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [{ type: 'text' as const, text: await reply() }],
        finishReason: { unified: 'stop' as const, raw: undefined },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      }),
    }),
  });
  const prompt =
    'A group of four cousins, quiet riverside break near Rishikesh, leaving from Noida.';

  it('works without a model, revalidates model output, and falls back when it fails', async () => {
    const u = as(h, await user(h, 'Asker'));
    h.setAi(null);
    const off = await u.post('/api/v1/intake/interpret', { prompt });
    expect(off.body.model).toEqual({ used: false, reason: 'not_configured' });
    expect(off.body.interpretation.origins[0].value.city).toBe('Noida');

    h.setAi(
      mock(async () =>
        JSON.stringify({
          partySize: { value: 4, span: 'A group of four' },
          origins: [],
          durationDays: null,
          month: null,
          destination: { value: 'Manali', span: 'trip to Manali' }, // invented: not in the text
          interests: [{ value: 'riverside', span: 'quiet riverside break' }],
          constraints: [],
        }),
      ),
    );
    const on = await u.post('/api/v1/intake/interpret', { prompt });
    expect(on.body.model.used).toBe(true);
    expect(on.body.interpretation.partySize).toMatchObject({ value: 4, origin: 'model' });
    expect(on.body.interpretation.destination?.value).not.toBe('Manali');
    expect(on.body.model.rejected).toContainEqual({
      field: 'destination',
      reason: 'not quoted from your request',
    });

    h.setAi(mock(async () => Promise.reject(new Error('provider down'))));
    const down = await u.post('/api/v1/intake/interpret', { prompt });
    expect(down.status).toBe(200);
    expect(down.body.model).toEqual({ used: false, reason: 'unavailable' });
    expect(down.body.interpretation.origins[0].value.city).toBe('Noida');
    h.setAi(null);
  });
});
describe('itinerary generation (F01)', () => {
  it('turns the group comparison into validated alternatives a member can save', async () => {
    const res = await as(h, null).post('/api/v1/itineraries/generate', {
      destinationId: 'rishikesh',
      group: true,
    });
    expect(res.status).toBe(200);
    const alts = res.body.alternatives as {
      style: string;
      metrics: { hardIssues: number; stops: number };
      plan: {
        travelers: unknown[];
        events: { id: string; fixedStart?: string }[];
        charges: { amount: unknown; provenance: { label: string } }[];
      };
    }[];
    expect(alts.map((a) => a.style)).toEqual(['balanced', 'relaxed', 'packed', 'budget']);
    expect(alts[0]!.plan.travelers).toHaveLength(5);
    // Every friend's chosen journey is a fixed arrival and departure in the plan.
    expect(alts[0]!.plan.events.filter((e) => e.id.startsWith('arrive-'))).toHaveLength(5);
    expect(alts[0]!.plan.events.filter((e) => e.id.startsWith('depart-'))).toHaveLength(5);
    // Only journey fares carry amounts, and they stay labelled estimates.
    for (const ch of alts[0]!.plan.charges)
      if (ch.amount !== null) expect(ch.provenance.label).toBe('estimated');
    for (const a of alts) expect(a.metrics.hardIssues).toBe(0);

    const u = as(h, await user(h, 'Planner'));
    const saved = await u.post('/api/v1/trips', { source: 'document', document: alts[1]!.plan });
    expect(saved.status).toBe(201);
    const head = await u.get(`/api/v1/trips/${saved.body.tripId}/branches/${saved.body.branchId}`);
    expect(head.body.document.events.length).toBe(alts[1]!.plan.events.length);
  });

  it('plans a solo trip from a date and explains unsupported places', async () => {
    const solo = await as(h, null).post('/api/v1/itineraries/generate', {
      destinationId: 'jaipur',
      startDate: '2027-01-08',
      days: 2,
      interests: ['culture'],
      styles: ['balanced', 'budget'],
    });
    expect(solo.status).toBe(200);
    expect(solo.body.alternatives).toHaveLength(2);
    expect(solo.body.alternatives[0].metrics.stops).toBeGreaterThan(3);
    const missing = await as(h, null).post('/api/v1/itineraries/generate', {
      destinationId: 'atlantis',
      startDate: '2027-01-08',
    });
    expect(missing.status).toBe(404);
    expect(missing.body.error.message).toMatch(/Covered: /);
  });
});
describe('conversational edits (F01)', () => {
  it('previews an instruction as commands and a diff, then applies it as a normal revision', async () => {
    const u = as(h, await user(h, 'Editor'));
    const t = (await u.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const url = `/api/v1/trips/${t.tripId}/branches/${t.branchId}`;
    const pv = await u.post(`${url}/edits/preview`, {
      instruction: 'add 2 hours to Hawa Mahal and skip the rooftop cafe',
      baseRevision: 1,
    });
    expect(pv.status).toBe(200);
    expect(pv.body.understood).toHaveLength(2);
    expect(pv.body.changes.length).toBeGreaterThan(0);
    // Previewing writes nothing.
    expect((await u.get(url)).body.revision.number).toBe(1);
    const commit = await u.post(`${url}/revisions`, {
      baseRevision: pv.body.baseRevision,
      message: 'Edit: add 2 hours to Hawa Mahal and skip the rooftop cafe',
      commands: pv.body.commands,
    });
    expect(commit.status).toBe(201);
    const head = (await u.get(url)).body;
    expect(head.document.events.some((e: { id: string }) => e.id === 'rooftop-cafe')).toBe(false);
    // A preview against an old revision is refused with a recovery hint.
    const stale = await u.post(`${url}/edits/preview`, {
      instruction: 'skip lunch',
      baseRevision: 1,
    });
    expect(stale.body.error.code).toBe('stale_revision');
  });
});
/** A minimal one-page PDF with a real text layer (Helvetica), built byte-exactly for tests. */
function makePdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[\\()]/g, (m) => `\\${m}`);
  const stream = `BT /F1 12 Tf 50 750 Td 16 TL ${lines.map((l) => `(${esc(l)}) '`).join(' ')} ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('booking imports (F01)', () => {
  it('stores a booking photo privately and leaves its fields for manual entry', async () => {
    const u = await user(h, 'Photo booking');
    const api = as(h, u);
    const t = (await api.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=',
      'base64',
    );
    const intent = await api.post('/api/v1/trips/' + t.tripId + '/uploads/intent', {
      mime: 'image/png',
      bytes: png.length,
      purpose: 'booking',
    });
    expect(intent.status).toBe(201);
    const path = '/api/v1/uploads/' + intent.body.uploadId;
    const uploaded = await h.app.inject({
      method: 'PUT',
      url: path + '/content',
      headers: { cookie: u.cookie, 'content-type': 'image/png' },
      remoteAddress: u.ip,
      payload: png,
    });
    expect(uploaded.statusCode).toBe(200);
    const confirmed = await api.post(path + '/confirm', {});
    expect(confirmed.status).toBe(200);
    expect(confirmed.body).toMatchObject({
      status: 'ready',
      extracted: {
        fields: [],
        note: 'Text is not read from photos. Enter the details from the image below.',
        duplicateOf: null,
      },
    });
    expect(confirmed.body.extracted).not.toHaveProperty('source');
    const stored = await h.db.upload.findUniqueOrThrow({ where: { id: intent.body.uploadId } });
    expect(stored).toMatchObject({ ownerId: u.id, purpose: 'booking', bytes: png.length });
    expect((await as(h, null).post(path + '/confirm', {})).status).toBe(401);
  });

  it('reads a PDF confirmation in an isolated worker and proposes fields to confirm', async () => {
    const u = await user(h, 'Pdf');
    const api = as(h, u);
    const t = (await api.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const pdf = makePdf([
      'IRCTC Electronic Reservation Slip',
      'PNR: 8401273395   Train 12916 Ashram Express',
      'Journey date: 14 Feb 2027   Dep 15:50   Journey time 5h 10m',
      '2 Passengers   Total fare Rs. 1,640.00',
    ]);
    const intent = await api.post(`/api/v1/trips/${t.tripId}/uploads/intent`, {
      mime: 'application/pdf',
      bytes: pdf.length,
      purpose: 'booking',
    });
    expect(intent.status).toBe(201);
    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/uploads/${intent.body.uploadId}/content`,
      headers: { cookie: u.cookie, 'content-type': 'application/pdf' },
      remoteAddress: u.ip,
      payload: pdf,
    });
    expect(put.statusCode).toBe(200);
    const confirm = await api.post(`/api/v1/uploads/${intent.body.uploadId}/confirm`, {});
    const fields = Object.fromEntries(
      confirm.body.extracted.fields.map((f: { field: string; value: string }) => [
        f.field,
        f.value,
      ]),
    );
    expect(fields).toMatchObject({
      bookingReference: '8401273395',
      departureTime: '15:50',
      passengers: '2',
      amount: '1640.00',
      mode: 'train',
      durationMin: '310',
    });
    // A file that claims to be a PDF but is not is discarded.
    const fake = Buffer.from('not a pdf at all');
    const i2 = await api.post(`/api/v1/trips/${t.tripId}/uploads/intent`, {
      mime: 'application/pdf',
      bytes: fake.length,
      purpose: 'booking',
    });
    await h.app.inject({
      method: 'PUT',
      url: `/api/v1/uploads/${i2.body.uploadId}/content`,
      headers: { cookie: u.cookie, 'content-type': 'application/pdf' },
      remoteAddress: u.ip,
      payload: fake,
    });
    const bad = await api.post(`/api/v1/uploads/${i2.body.uploadId}/confirm`, {});
    expect(bad.status).toBe(400);

    // Shared links: restricted social networks are not contacted; private targets are refused.
    const insta = await api.post(`/api/v1/trips/${t.tripId}/imports/url`, {
      url: 'https://www.instagram.com/p/abc123/',
    });
    expect(insta.body.restricted).toBe(true);
    for (const url of ['http://127.0.0.1:4000/api/v1/health/ready', 'http://169.254.169.254/'])
      expect((await api.post(`/api/v1/trips/${t.tripId}/imports/url`, { url })).status).toBe(400);
  });
});
describe('revisions, stale writes and idempotency (stage 8)', () => {
  it('commits, rejects stale writes with a recovery hint, replays idempotently and restores', async () => {
    const u = await user(h, 'Editor');
    const api = as(h, u);
    const t = (await api.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const base = `/api/v1/trips/${t.tripId}/branches/${t.branchId}`;
    const body = {
      baseRevision: 1,
      requestId: 'req-rename-1',
      commands: [{ type: 'event.update', eventId: 'lunch', patch: { durationMin: 45 } }],
    };
    const a = await api.post(`${base}/revisions`, body);
    expect(a.status).toBe(201);
    expect(a.body.revision.number).toBe(2);
    const replay = await api.post(`${base}/revisions`, body);
    expect(replay.status).toBe(201);
    expect(replay.body.revision.id).toBe(a.body.revision.id);
    expect(replay.body.replayed).toBe(true);
    const reuse = await api.post(`${base}/revisions`, {
      ...body,
      commands: [{ type: 'plan.rename', title: 'other' }],
    });
    expect(reuse.status).toBe(422);
    expect(reuse.body.error.code).toBe('idempotency_mismatch');
    const stale = await api.post(`${base}/revisions`, {
      baseRevision: 1,
      commands: [{ type: 'plan.rename', title: 'late' }],
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('stale_revision');
    expect(stale.body.error.recovery.headRevision).toBe(2);
    const head = await api.get(base);
    expect(
      head.body.document.events.find((e: { id: string }) => e.id === 'lunch').durationMin,
    ).toBe(45);
    const hist = await api.get(`${base}/revisions`);
    const first = hist.body.items.find((r: { number: number }) => r.number === 1);
    const restored = await api.post(`${base}/restore`, { revisionId: first.id, baseRevision: 2 });
    expect(restored.body.revision.number).toBe(3);
    const after = await api.get(base);
    expect(
      after.body.document.events.find((e: { id: string }) => e.id === 'lunch').durationMin,
    ).toBe(60);
    expect((await api.get(`${base}/revisions`)).body.items).toHaveLength(3);
  });

  it('rejects invalid plans with field issues', async () => {
    const u = await user(h, 'Validator');
    const api = as(h, u);
    const t = (await api.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const r = await api.post(`/api/v1/trips/${t.tripId}/branches/${t.branchId}/revisions`, {
      baseRevision: 1,
      commands: [{ type: 'event.update', eventId: 'lunch', patch: { after: ['ghost'] } }],
    });
    expect(r.status).toBe(422);
    expect(r.body.error.fieldIssues.length).toBeGreaterThan(0);
  });
});

describe('collaboration, roles and privacy (F04)', () => {
  it('blocks budget probing, private-place takeover and reversible hashes', async () => {
    const owner = await user(h, 'Prober Owner');
    const editor = await user(h, 'Prober');
    const o = as(h, owner);
    const e = as(h, editor);
    const t = (await o.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const T = `/api/v1/trips/${t.tripId}`;
    const inv = await o.post(`${T}/invites`, { role: 'editor' });
    const joined = (await e.post('/api/v1/invites/accept', { token: inv.body.token })).body;
    // A tiny private ceiling so the owner's budget issue exists in every evaluation.
    await o.put(`${T}/me/private`, { budgetMinor: 100 });
    const b = `${T}/branches/${t.branchId}`;
    const head = (await e.get(b)).body;
    const ownerTraveler = (await o.get(b)).body.me.travelerId as string;

    // The invitee got their own private starting point, not someone else's home.
    const mine = head.document.travelers.find((x: { id: string }) => x.id === joined.travelerId);
    expect(mine.originPlaceId).toBe(`origin-${joined.travelerId}`);
    expect(
      head.document.places.find((p: { id: string }) => p.id === mine.originPlaceId).private,
    ).toBe(true);

    // No reversible input hash, and redacted issues carry positional ids only.
    expect(head.evaluation.inputHash).toBeUndefined();
    const red = head.evaluation.issues.filter((i: { private?: boolean }) => i.private);
    expect(red.length).toBeGreaterThan(0);
    for (const i of red) expect(i.id).toMatch(/:redacted$/);

    // Cutting another traveler's budget in a what-if is refused; your own or the group's is fine.
    const probe = (participantId?: string) =>
      e.post(`${b}/scenarios/preview`, {
        baseRevision: head.revision.number,
        scenario: [
          {
            type: 'budget.reduce',
            amountMinor: 12_345,
            ...(participantId ? { participantId } : {}),
          },
        ],
        locks: [],
      });
    expect((await probe(ownerTraveler)).status).toBe(403);
    expect((await probe(joined.travelerId)).status).toBe(200);
    expect((await probe()).status).toBe(200);

    // Someone else's private place cannot be edited, made public or adopted as your origin.
    const commit = (commands: unknown[]) =>
      e.post(`${b}/revisions`, { baseRevision: head.revision.number, commands });
    expect(
      (
        await commit([
          { type: 'place.update', placeId: 'origin-jaipur', patch: { private: false } },
        ])
      ).status,
    ).toBe(403);
    expect(
      (
        await commit([
          {
            type: 'traveler.update',
            travelerId: joined.travelerId,
            patch: { originPlaceId: 'origin-jaipur' },
          },
        ])
      ).status,
    ).toBe(403);
    expect(
      (
        await commit([
          {
            type: 'place.update',
            placeId: mine.originPlaceId,
            patch: { name: 'Near Sindhi Camp' },
          },
        ])
      ).status,
    ).toBe(201);
  });

  it('invites, enforces roles, keeps private budgets private and revokes access', async () => {
    const owner = await user(h, 'Owner');
    const editor = await user(h, 'Ed');
    const viewer = await user(h, 'Vi');
    const o = as(h, owner);
    const t = (await o.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const inv = await o.post(`/api/v1/trips/${t.tripId}/invites`, { role: 'editor', maxUses: 1 });
    expect(inv.status).toBe(201);
    const vinv = await o.post(`/api/v1/trips/${t.tripId}/invites`, { role: 'viewer', maxUses: 1 });
    expect(
      (await as(h, editor).post('/api/v1/invites/accept', { token: inv.body.token })).body.joined,
    ).toBe(true);
    // Single-use: a second account cannot reuse it.
    expect(
      (await as(h, viewer).post('/api/v1/invites/accept', { token: inv.body.token })).status,
    ).toBe(410);
    expect(
      (await as(h, viewer).post('/api/v1/invites/accept', { token: vinv.body.token })).body.joined,
    ).toBe(true);

    // Owner stores a distinctive private ceiling.
    expect(
      (
        await o.put(`/api/v1/trips/${t.tripId}/me/private`, {
          budgetMinor: DISTINCT_BUDGET,
          origin: 'Flat 9, Secret Lane',
        })
      ).status,
    ).toBe(200);
    const trip = await o.get(`/api/v1/trips/${t.tripId}`);
    const branchUrl = `/api/v1/trips/${t.tripId}/branches/${t.branchId}`;
    const head = (await as(h, editor).get(branchUrl)).body;
    const payloads = [
      (await as(h, editor).get(branchUrl)).raw,
      (await as(h, viewer).get(branchUrl)).raw,
      (await as(h, editor).get(`/api/v1/trips/${t.tripId}`)).raw,
      (await as(h, editor).get(`/api/v1/trips/${t.tripId}/offline-pack`)).raw,
      (
        await as(h, editor).post(`${branchUrl}/scenarios/preview`, {
          baseRevision: head.revision.number,
          scenario: [{ type: 'participant.withdraw', participantId: 'guest-5' }],
          locks: [],
        })
      ).raw,
      (await as(h, editor).get(`/api/v1/trips/${t.tripId}/me/private`)).raw,
    ];
    for (const p of payloads) {
      expect(p).not.toContain(String(DISTINCT_BUDGET));
      expect(p).not.toContain('7,31,337');
      expect(p).not.toContain('Secret Lane');
    }
    // The owner sees their own ceiling.
    expect((await o.get(`/api/v1/trips/${t.tripId}/me/private`)).body.private.budgetMinor).toBe(
      DISTINCT_BUDGET,
    );
    const mine = (await o.get(branchUrl)).body.evaluation.myBudget;
    expect(mine.ceilingMinor).toBe(DISTINCT_BUDGET);

    // Viewer can read but not edit or vote.
    expect(
      (
        await as(h, viewer).post(`${branchUrl}/revisions`, {
          baseRevision: head.revision.number,
          commands: [{ type: 'plan.rename', title: 'x' }],
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await as(h, viewer).post(`/api/v1/trips/${t.tripId}/votes`, {
          subjectType: 'branch',
          subjectId: t.branchId,
          value: 1,
        })
      ).status,
    ).toBe(403);
    // Editor cannot change another traveler's personal entity.
    expect(
      (
        await as(h, editor).post(`${branchUrl}/revisions`, {
          baseRevision: head.revision.number,
          commands: [
            { type: 'traveler.update', travelerId: 'guest-1', patch: { name: 'Renamed' } },
          ],
        })
      ).status,
    ).toBe(403);

    // Remove the editor: access ends immediately.
    const edMember =
      trip.body.members.find((m: { name: string }) => m.name === 'Ed') ??
      (await o.get(`/api/v1/trips/${t.tripId}`)).body.members.find(
        (m: { name: string }) => m.name === 'Ed',
      );
    expect((await o.del(`/api/v1/trips/${t.tripId}/members/${edMember.id}`)).status).toBe(200);
    expect((await as(h, editor).get(branchUrl)).status).toBe(404);
  });

  it('binds approvals to a revision and refuses to finalise a changed plan', async () => {
    const owner = await user(h, 'Approver');
    const o = as(h, owner);
    const t = (await o.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const b = `/api/v1/trips/${t.tripId}/branches/${t.branchId}`;
    const rev1 = (await o.get(b)).body.revision;
    expect(
      (
        await o.post(`/api/v1/trips/${t.tripId}/approvals`, {
          branchId: t.branchId,
          revisionId: rev1.id,
        })
      ).status,
    ).toBe(200);
    await o.post(`${b}/revisions`, {
      baseRevision: 1,
      commands: [{ type: 'event.update', eventId: 'lunch', patch: { durationMin: 50 } }],
    });
    const approvals = (await o.get(`/api/v1/trips/${t.tripId}/approvals`)).body.items;
    expect(approvals[0].valid).toBe(false);
    const stale = await o.post(`/api/v1/trips/${t.tripId}/finalize`, {
      branchId: t.branchId,
      revisionId: rev1.id,
    });
    expect(stale.status).toBe(409);
    const rev2 = (await o.get(b)).body.revision;
    const ok = await o.post(`/api/v1/trips/${t.tripId}/finalize`, {
      branchId: t.branchId,
      revisionId: rev2.id,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.finalized).toBe(true);
  });

  it('applies decision rules: proposals, version-bound branch votes and a named final approver', async () => {
    const owner = await user(h, 'Decider');
    const org = await user(h, 'Co-organizer');
    const ed = await user(h, 'Voter');
    const o = as(h, owner);
    const t = (await o.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const T = `/api/v1/trips/${t.tripId}`;
    for (const [u, role] of [
      [org, 'organizer'],
      [ed, 'editor'],
    ] as const) {
      const inv = await o.post(`${T}/invites`, { role });
      expect(
        (await as(h, u).post('/api/v1/invites/accept', { token: inv.body.token })).status,
      ).toBe(200);
    }
    const info = (await o.get(T)).body;
    const memberOf = (name: string) =>
      info.members.find((m: { name: string }) => m.name === name).id as string;

    // Only the owner defines the decision rule and the approver.
    expect((await as(h, org).patch(T, { decisionRule: 'unanimous' })).status).toBe(403);
    // Only an owner or organizer can be the final approver.
    expect((await o.patch(T, { finalApproverMemberId: memberOf('Voter') })).status).toBe(400);
    expect(
      (
        await o.patch(T, {
          decisionRule: 'majority_then_organizer',
          finalApproverMemberId: memberOf('Co-organizer'),
        })
      ).status,
    ).toBe(200);
    expect((await o.get(T)).body.trip.finalApproverMemberId).toBe(memberOf('Co-organizer'));

    // A destination proposal: votes need a real subject of the right kind.
    const prop = await as(h, ed).post(`${T}/comments`, {
      body: 'Udaipur instead?',
      kind: 'destination',
    });
    expect(prop.status).toBe(201);
    expect(
      (await o.post(`${T}/votes`, { subjectType: 'proposal', subjectId: prop.body.id, value: 1 }))
        .status,
    ).toBe(404);
    expect(
      (
        await o.post(`${T}/votes`, {
          subjectType: 'destination',
          subjectId: '00000000-0000-4000-8000-000000000000',
          value: 1,
        })
      ).status,
    ).toBe(404);
    await o.post(`${T}/votes`, { subjectType: 'destination', subjectId: prop.body.id, value: 1 });
    await as(h, ed).post(`${T}/votes`, {
      subjectType: 'destination',
      subjectId: prop.body.id,
      value: -1,
    });
    const tally = (await o.get(`${T}/votes`)).body;
    expect(tally.eligibleVoters).toBe(3);
    const d = tally.items.find((x: { subjectId: string }) => x.subjectId === prop.body.id);
    expect(d).toMatchObject({ up: 1, down: 1, pending: 1 });
    const comments = (await o.get(`${T}/comments`)).body.items;
    expect(comments.find((c: { id: string }) => c.id === prop.body.id).kind).toBe('destination');

    // Branch votes bind to the revision reviewed and go stale after a change.
    const b = `${T}/branches/${t.branchId}`;
    const rev1 = (await o.get(b)).body.revision;
    await as(h, ed).post(`${T}/votes`, {
      subjectType: 'branch',
      subjectId: t.branchId,
      revisionId: rev1.id,
      value: 1,
    });
    await o.post(`${b}/revisions`, {
      baseRevision: rev1.number,
      commands: [{ type: 'event.update', eventId: 'lunch', patch: { durationMin: 55 } }],
    });
    const after = (await o.get(`${T}/votes`)).body.items.find(
      (x: { subjectId: string }) => x.subjectId === t.branchId,
    );
    expect(after).toMatchObject({ up: 0, stale: 1, pending: 3 });
    expect(
      (
        await as(h, ed).post(`${T}/votes`, {
          subjectType: 'branch',
          subjectId: t.branchId,
          revisionId: rev1.id,
          value: 1,
        })
      ).status,
    ).toBe(409);

    // Nobody but the owner can demote the named approver to get around them.
    const approverMember = memberOf('Co-organizer');
    expect(
      (await as(h, ed).patch(`${T}/members/${approverMember}`, { role: 'editor' })).status,
    ).toBe(403);
    // The owner is not the named approver, so only the co-organizer can finalise.
    const rev2 = (await o.get(b)).body.revision;
    for (const u of [owner, ed])
      await as(h, u).post(`${T}/approvals`, { branchId: t.branchId, revisionId: rev2.id });
    const denied = await o.post(`${T}/finalize`, { branchId: t.branchId, revisionId: rev2.id });
    expect(denied.status).toBe(403);
    expect(denied.body.error.message).toMatch(/Co-organizer is this trip's final approver/);
    const ok = await as(h, org).post(`${T}/finalize`, {
      branchId: t.branchId,
      revisionId: rev2.id,
    });
    expect(ok.status).toBe(200);
  });
});

describe('what-if and repair over the API (F03)', () => {
  it('previews without writing and applies only by an explicit, revision-checked write', async () => {
    const u = await user(h, 'Repairer');
    const api = as(h, u);
    const t = (await api.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const b = `/api/v1/trips/${t.tripId}/branches/${t.branchId}`;
    const p = await api.post(`${b}/scenarios/preview`, {
      baseRevision: 1,
      scenario: [{ type: 'day.delay', dayId: 'sunday', minutes: 90 }],
      locks: ['rooftop-cafe'],
    });
    expect(p.status).toBe(200);
    expect(p.body.status).toBe('repaired');
    expect(p.body.best.leverIds.sort()).toEqual(['shorten-bazaar', 'shorten-lunch']);
    // Preview wrote nothing.
    expect((await api.get(b)).body.revision.number).toBe(1);
    const applied = await api.post(`${b}/scenarios/apply`, {
      previewId: p.body.previewId,
      candidate: 'best',
      baseRevision: 1,
      requestId: 'apply-1',
    });
    expect(applied.status).toBe(201);
    const doc = (await api.get(b)).body.document;
    expect(doc.events.find((e: { id: string }) => e.id === 'johari-bazaar').durationMin).toBe(15);
    expect(doc.events.find((e: { id: string }) => e.id === 'rooftop-cafe')).toBeDefined();
    // Applying the same preview to the new head is a stale write.
    expect(
      (
        await api.post(`${b}/scenarios/apply`, {
          previewId: p.body.previewId,
          candidate: 'best',
          baseRevision: 2,
        })
      ).status,
    ).toBe(409);
  });
});

describe('optional repair solver (F03)', () => {
  it('asks the solver only for large searches and adopts nothing the engine does not confirm', async () => {
    const u = as(h, await user(h, 'Solver'));
    const { JAIPUR_PLAN } = await import('@roamtwice/fixtures');
    // Fourteen levers: past the exhaustive limit, so the engine searches by size.
    const extra = [
      'sat-lunch',
      'sat-amber',
      'sat-sunset',
      'sat-dinner',
      'hawa-mahal',
      'lunch',
    ].flatMap((id) =>
      [5, 10].map((m) => ({
        id: `shorten-${id}-${m}`,
        kind: 'event.shorten',
        eventId: id,
        minutes: m,
        label: `Shorten ${id} by ${m} min`,
      })),
    );
    const doc = { ...JAIPUR_PLAN, levers: [...JAIPUR_PLAN.levers, ...extra] };
    const t = (await u.post('/api/v1/trips', { source: 'document', document: doc })).body;
    const url = `/api/v1/trips/${t.tripId}/branches/${t.branchId}/scenarios/preview`;
    const body = {
      baseRevision: 1,
      scenario: [{ type: 'day.delay', dayId: 'sunday', minutes: 90 }],
      locks: [],
    };
    const seen: string[] = [];
    h.setOptimizer({
      solve: async (p) => {
        seen.push(JSON.stringify(p));
        return { status: 'optimal', lever_ids: ['skip-cafe'], wall_ms: 3 };
      },
    });
    const a = await u.post(url, body);
    expect(a.body.exhaustive).toBe(false);
    expect(a.body.best.leverIds).toEqual(['skip-cafe']);
    expect(a.body.solver).toEqual({
      used: true,
      adopted: false,
      reason: 'engine search already found an equal or better repair',
    });
    expect(seen[0]).not.toContain('guest-');
    expect(JSON.parse(seen[0]!).levers).toHaveLength(16);

    h.setOptimizer({
      solve: async () => ({ status: 'optimal', lever_ids: ['invented'], wall_ms: 1 }),
    });
    expect((await u.post(url, body)).body.solver.reason).toMatch(/unknown or locked/);

    h.setOptimizer({ solve: async () => Promise.reject(new Error('down')) });
    const down = await u.post(url, body);
    expect(down.status).toBe(200);
    expect(down.body.solver.used).toBe(false);
    expect(down.body.best.leverIds).toEqual(['skip-cafe']);
    h.setOptimizer(null);
  });
});
describe('expenses and offline sync (F10)', () => {
  it('records each client command once across repeated reconnects and conserves balances', async () => {
    const u = await user(h, 'Payer');
    const api = as(h, u);
    const t = (await api.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const cmds = [
      {
        type: 'expense.add',
        clientId: 'exp-0001-abcd',
        payload: {
          kind: 'payment',
          currency: 'INR',
          amountMinor: 10000,
          payerId: 'guest-1',
          split: [{ travelerId: 'guest-1' }, { travelerId: 'guest-2' }, { travelerId: 'guest-3' }],
          occurredAt: '2027-02-14T07:00:00.000Z',
        },
      },
      {
        type: 'actual.checkin',
        clientId: 'chk-0001-abcd',
        payload: { eventId: 'hawa-mahal', observedAt: '2027-02-14T05:10:00.000Z' },
      },
      {
        type: 'actual.checkin',
        clientId: 'chk-0002-abcd',
        payload: { eventId: 'deleted-stop', observedAt: '2027-02-14T05:10:00.000Z' },
      },
    ];
    const first = await api.post(`/api/v1/trips/${t.tripId}/sync`, { commands: cmds });
    expect(first.body.receipts.map((r: { result: string }) => r.result)).toEqual([
      'applied',
      'applied',
      'rejected',
    ]);
    const second = await api.post(`/api/v1/trips/${t.tripId}/sync`, { commands: cmds });
    expect(second.body.receipts.map((r: { result: string }) => r.result)).toEqual([
      'duplicate',
      'duplicate',
      'rejected',
    ]);
    const third = await api.post(`/api/v1/trips/${t.tripId}/sync`, { commands: cmds });
    expect(third.body.receipts[0].result).toBe('duplicate');
    const ex = await api.get(`/api/v1/trips/${t.tripId}/expenses`);
    expect(ex.body.items).toHaveLength(1);
    const shares = ex.body.balances.map((b: { shareMinor: number }) => b.shareMinor).sort();
    expect(shares).toEqual([3333, 3333, 3334].sort());
    expect(ex.body.balances.reduce((a: number, b: { netMinor: number }) => a + b.netMinor, 0)).toBe(
      0,
    );
  });
});

describe('branches and merge (F07)', () => {
  it('merges independent changes, surfaces conflicts and keeps both histories', async () => {
    const u = await user(h, 'Brancher');
    const api = as(h, u);
    const t = (await api.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    const alt = await api.post(`/api/v1/trips/${t.tripId}/branches`, { name: 'Relaxed' });
    expect(alt.status).toBe(201);
    const mainUrl = `/api/v1/trips/${t.tripId}/branches/${t.branchId}`;
    const altUrl = `/api/v1/trips/${t.tripId}/branches/${alt.body.branchId}`;
    await api.post(`${mainUrl}/revisions`, {
      baseRevision: 1,
      commands: [{ type: 'event.update', eventId: 'lunch', patch: { durationMin: 50 } }],
    });
    await api.post(`${altUrl}/revisions`, {
      baseRevision: 1,
      commands: [
        { type: 'event.update', eventId: 'hawa-mahal', patch: { durationMin: 90 } },
        { type: 'event.update', eventId: 'lunch', patch: { durationMin: 75 } },
      ],
    });
    const preview = await api.post(`/api/v1/trips/${t.tripId}/merge/preview`, {
      sourceBranchId: alt.body.branchId,
      targetBranchId: t.branchId,
    });
    expect(preview.body.conflicts.map((c: { id: string }) => c.id)).toEqual([
      'events:lunch:durationMin',
    ]);
    const blocked = await api.post(`/api/v1/trips/${t.tripId}/merge`, {
      sourceBranchId: alt.body.branchId,
      targetBranchId: t.branchId,
    });
    expect(blocked.status).toBe(409);
    const merged = await api.post(`/api/v1/trips/${t.tripId}/merge`, {
      sourceBranchId: alt.body.branchId,
      targetBranchId: t.branchId,
      resolutions: { 'events:lunch:durationMin': 'theirs' },
    });
    expect(merged.status).toBe(201);
    const doc = (await api.get(mainUrl)).body.document;
    expect(doc.events.find((e: { id: string }) => e.id === 'hawa-mahal').durationMin).toBe(90);
    expect(doc.events.find((e: { id: string }) => e.id === 'lunch').durationMin).toBe(75);
    expect(merged.body.revision.parentIds).toHaveLength(2);
    expect((await api.get(`${altUrl}/revisions`)).body.items).toHaveLength(2);
  });
});

describe('public sharing and forks (F11)', () => {
  it('publishes a sanitised snapshot, lets a stranger fork it, then revokes it', async () => {
    const owner = await user(h, 'Publisher');
    const o = as(h, owner);
    const t = (await o.post('/api/v1/trips', { source: 'sample', sampleId: 'jaipur' })).body;
    await o.put(`/api/v1/trips/${t.tripId}/me/private`, { budgetMinor: DISTINCT_BUDGET });
    const rev = (await o.get(`/api/v1/trips/${t.tripId}/branches/${t.branchId}`)).body.revision;
    const pub = await o.post(`/api/v1/trips/${t.tripId}/publications`, {
      revisionId: rev.id,
      region: 'Rajasthan',
      interests: ['culture'],
    });
    expect(pub.status).toBe(201);
    const pageRes = await as(h, null).get(`/api/v1/public/plans/${pub.body.slug}`);
    expect(pageRes.status).toBe(200);
    for (const secret of [
      String(DISTINCT_BUDGET),
      'sample-train-out',
      'Malviya Nagar',
      'Aarav',
      owner.email,
    ])
      expect(pageRes.raw).not.toContain(secret);
    const stranger = await user(h, 'Stranger');
    const fork = await as(h, stranger).post(`/api/v1/public/plans/${pub.body.slug}/fork`);
    expect(fork.status).toBe(201);
    const forked = (
      await as(h, stranger).get(`/api/v1/trips/${fork.body.tripId}/branches/${fork.body.branchId}`)
    ).body;
    expect(forked.document.travelers).toHaveLength(1);
    expect(forked.document.charges.every((c: { status: string }) => c.status === 'estimate')).toBe(
      true,
    );
    // Forking onto new dates moves every day by the same offset and reports it.
    const first = forked.document.days[0].date as string;
    const later = new Date(Date.parse(`${first}T00:00:00Z`) + 10 * 864e5)
      .toISOString()
      .slice(0, 10);
    const moved = await as(h, stranger).post(`/api/v1/public/plans/${pub.body.slug}/fork`, {
      startDate: later,
    });
    expect(moved.status).toBe(201);
    expect(moved.body.dates).toMatchObject({ from: later, shiftDays: 10 });
    const movedDoc = (
      await as(h, stranger).get(
        `/api/v1/trips/${moved.body.tripId}/branches/${moved.body.branchId}`,
      )
    ).body.document;
    expect(
      movedDoc.days.map((d: { date: string }, i: number) =>
        Math.round(
          (Date.parse(`${d.date}T00:00:00Z`) -
            Date.parse(`${forked.document.days[i].date}T00:00:00Z`)) /
            864e5,
        ),
      ),
    ).toEqual(forked.document.days.map(() => 10));
    expect(
      (
        await as(h, stranger).post(`/api/v1/public/plans/${pub.body.slug}/fork`, {
          startDate: '2027-02-30',
        })
      ).status,
    ).toBe(422);
    expect((await o.del(`/api/v1/publications/${pub.body.id}`)).status).toBe(200);
    expect((await as(h, null).get(`/api/v1/public/plans/${pub.body.slug}`)).status).toBe(410);
    expect((await as(h, stranger).post(`/api/v1/public/plans/${pub.body.slug}/fork`)).status).toBe(
      410,
    );
  });
});
