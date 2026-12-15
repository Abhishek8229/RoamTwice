import type { FastifyInstance } from 'fastify';
import { errors } from '@roamtwice/contracts';
import { randomUUID } from 'node:crypto';
import { requireUser, type AppDeps, accountLimit } from '../context';
import { requireMember } from '../lib/access';
import { extractPdfText } from '../lib/pdf-text';
import { safeFetch, UnsafeUrlError } from '../lib/safe-fetch';

/** Private uploads (booking confirmations, photos). Signature, type and size are validated on confirm. */
const ALLOWED: Record<string, { max: number; magic: (b: Buffer) => boolean }> = {
  'image/jpeg': {
    max: 8 * 1024 * 1024,
    magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  'image/png': {
    max: 8 * 1024 * 1024,
    magic: (b) =>
      b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  'image/webp': {
    max: 8 * 1024 * 1024,
    magic: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP',
  },
  'application/pdf': {
    max: 10 * 1024 * 1024,
    magic: (b) => b.subarray(0, 5).toString() === '%PDF-',
  },
  'text/plain': { max: 256 * 1024, magic: (b) => !b.subarray(0, 4096).includes(0) },
};

/** Human size limit for error messages (text uploads are capped in KB, files in MB). */
const limitText = (max: number) =>
  max >= 1048576 ? `${Math.round(max / 1048576)} MB` : `${Math.round(max / 1024)} KB`;

export function mediaRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db } = deps;

  /** Validate stored bytes, extract proposed fields and flag duplicates (shared by file and link imports). */
  async function finalizeUpload(
    userId: string,
    up: { id: string; mime: string; objectKey: string; tripId: string | null },
    body: Buffer,
  ) {
    const user = { id: userId };
    const rule = ALLOWED[up.mime]!;
    // An empty object passes the text/plain signature check, so emptiness is checked first.
    const problem =
      body.length === 0
        ? 'The file is empty. It was discarded.'
        : body.length > rule.max
          ? `The file is larger than the ${limitText(rule.max)} limit. It was discarded.`
          : !rule.magic(body)
            ? 'The file content does not match its type. It was discarded.'
            : null;
    if (problem) {
      await deps.storage.remove(up.objectKey).catch(() => undefined);
      await db.upload.update({
        where: { id: up.id },
        data: { status: 'rejected', deletedAt: new Date() },
      });
      throw errors.badRequest(problem);
    }
    // Text confirmations get a conservative extraction; every money/date/passenger field must be confirmed by the traveler.
    let extracted: ReturnType<typeof extractFromText>;
    if (up.mime === 'text/plain')
      extracted = extractFromText(body.toString('utf8').slice(0, 20000));
    else if (up.mime === 'application/pdf') {
      try {
        const { text } = await extractPdfText(body);
        extracted = text.trim()
          ? extractFromText(text.slice(0, 20000))
          : {
              fields: [],
              note: 'This PDF has no text layer (it may be a scan). Enter the details from it below.',
            };
      } catch {
        extracted = {
          fields: [],
          note: 'The PDF could not be read safely. Enter the details from it below.',
        };
      }
    } else
      extracted = {
        fields: [],
        note: 'Text is not read from photos. Enter the details from the image below.',
      };
    // Duplicate bookings: the same reference already imported by this traveler into this trip.
    const ref = (extracted.fields as { field: string; value: string }[]).find(
      (f) => f.field === 'bookingReference',
    )?.value;
    let duplicateOf: string | null = null;
    if (ref && up.tripId) {
      const others = await db.upload.findMany({
        where: {
          tripId: up.tripId,
          ownerId: user.id,
          purpose: 'booking',
          status: 'ready',
          deletedAt: null,
          NOT: { id: up.id },
        },
        select: { id: true, extracted: true },
      });
      duplicateOf =
        others.find((o) =>
          (
            (o.extracted as { fields?: { field: string; value: string }[] } | null)?.fields ?? []
          ).some((f) => f.field === 'bookingReference' && f.value === ref),
        )?.id ?? null;
    }
    const stored = { ...extracted, duplicateOf };
    await db.upload.update({
      where: { id: up.id },
      data: { status: 'ready', bytes: body.length, extracted: stored },
    });
    return { uploadId: up.id, status: 'ready', extracted: stored };
  }

  app.post(
    '/api/v1/trips/:tripId/uploads/intent',
    { config: { rateLimit: accountLimit(deps, 30, '10 minutes') } },
    async (req, reply) => {
      const user = await requireUser(deps, req);
      const { tripId } = req.params as { tripId: string };
      await requireMember(db, tripId, user.id, 'editor');
      const { mime, bytes, purpose } = (req.body ?? {}) as {
        mime?: string;
        bytes?: number;
        purpose?: string;
      };
      const rule = mime ? ALLOWED[mime] : undefined;
      if (!rule)
        throw errors.badRequest('Unsupported file type. Use JPEG, PNG, WebP, PDF or plain text.');
      if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0)
        throw errors.badRequest('The file is empty or its size is missing. Choose another file.');
      if (bytes > rule.max)
        throw errors.badRequest(`File is too large (limit ${limitText(rule.max)})`);
      if (!['booking', 'photo'].includes(purpose ?? ''))
        throw errors.badRequest('Unknown upload purpose');
      const objectKey = `uploads/${tripId}/${randomUUID()}`;
      const up = await db.upload.create({
        data: { tripId, ownerId: user.id, objectKey, purpose: purpose!, mime: mime!, bytes },
      });
      const url = await deps.storage.signedPut(objectKey, mime!, bytes, 300);
      return reply.status(201).send({ uploadId: up.id, url, expiresInSec: 300 });
    },
  );

  // Same-origin upload path (avoids exposing the object store to the browser). Raw bytes, size-capped.
  app.addContentTypeParser(
    [
      'application/octet-stream',
      'image/jpeg',
      'image/png',
      'image/webp',
      'application/pdf',
      'text/plain',
    ],
    { parseAs: 'buffer', bodyLimit: 10 * 1024 * 1024 },
    (_req, body, done) => done(null, body),
  );
  app.put('/api/v1/uploads/:uploadId/content', { bodyLimit: 10 * 1024 * 1024 }, async (req) => {
    const user = await requireUser(deps, req);
    const { uploadId } = req.params as { uploadId: string };
    const up = await db.upload.findUnique({ where: { id: uploadId } });
    if (!up || up.ownerId !== user.id || up.status !== 'pending') throw errors.notFound();
    const body = req.body as Buffer;
    const max = ALLOWED[up.mime]!.max;
    if (!Buffer.isBuffer(body) || body.length === 0)
      throw errors.badRequest('The upload is empty. Choose a file with content.');
    if (body.length > max) throw errors.badRequest(`File is too large (limit ${limitText(max)})`);
    await deps.storage.put(up.objectKey, body, up.mime);
    return { received: body.length };
  });

  app.get('/api/v1/trips/:tripId/uploads', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const rows = await db.upload.findMany({
      where: { tripId, ownerId: user.id, deletedAt: null, status: 'ready' },
      orderBy: { createdAt: 'asc' },
    });
    return {
      items: rows.map((u) => ({
        id: u.id,
        purpose: u.purpose,
        mime: u.mime,
        bytes: u.bytes,
        extracted: u.extracted,
        createdAt: u.createdAt.toISOString(),
      })),
    };
  });

  app.post('/api/v1/uploads/:uploadId/confirm', async (req) => {
    const user = await requireUser(deps, req);
    const { uploadId } = req.params as { uploadId: string };
    const up = await db.upload.findUnique({ where: { id: uploadId } });
    if (!up || up.ownerId !== user.id || up.deletedAt) throw errors.notFound();
    let body: Buffer;
    try {
      body = await deps.storage.get(up.objectKey);
    } catch {
      throw errors.badRequest('Upload not received yet — retry the upload');
    }
    return finalizeUpload(user.id, up, body);
  });

  /**
   * Import from a shared link (F01). Social networks that do not permit fetching are not
   * contacted: the traveler pastes the caption instead. Other links are fetched through
   * safeFetch (public addresses only, byte/time caps), reduced to text, stored as a private
   * text upload and reviewed exactly like a pasted confirmation.
   */
  app.post(
    '/api/v1/trips/:tripId/imports/url',
    { config: { rateLimit: accountLimit(deps, 20, '10 minutes') } },
    async (req, reply) => {
      const user = await requireUser(deps, req);
      const { tripId } = req.params as { tripId: string };
      await requireMember(db, tripId, user.id, 'editor');
      const { url } = (req.body ?? {}) as { url?: string };
      if (!url || url.length > 2000) throw errors.badRequest('Paste a link');
      let host = '';
      try {
        host = new URL(url).hostname.toLowerCase();
      } catch {
        throw errors.badRequest('That is not a valid link');
      }
      if (RESTRICTED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`)))
        return reply.send({
          restricted: true,
          message: `${host} does not allow other apps to read its posts. Open the post, copy its caption or the booking text, and paste it below instead.`,
        });
      let page;
      try {
        page = await safeFetch(url);
      } catch (err) {
        throw errors.badRequest(
          err instanceof UnsafeUrlError
            ? err.message
            : 'The site could not be reached. Paste the text from the page instead.',
        );
      }
      if (page.status >= 400)
        throw errors.badRequest(
          `The site answered ${page.status}. If it needs a login, paste the text from the page instead.`,
        );
      if (!/text\/(html|plain)/i.test(page.contentType))
        throw errors.badRequest(
          'That link is not a web page. Download the file and upload it instead.',
        );
      const { title, text } = pageText(page.body.toString('utf8'), page.contentType);
      const content = Buffer.from(
        `Imported from ${page.url}${title ? `\n${title}` : ''}\n\n${text}`.slice(0, 200_000),
        'utf8',
      );
      const objectKey = `uploads/${tripId}/${randomUUID()}`;
      await deps.storage.put(objectKey, content, 'text/plain');
      const up = await db.upload.create({
        data: {
          tripId,
          ownerId: user.id,
          objectKey,
          purpose: 'booking',
          mime: 'text/plain',
          bytes: content.length,
        },
      });
      const out = await finalizeUpload(user.id, up, content);
      return reply
        .status(201)
        .send({ ...out, source: { url: page.url, title, truncated: page.truncated } });
    },
  );

  app.get('/api/v1/uploads/:uploadId', async (req) => {
    const user = await requireUser(deps, req);
    const { uploadId } = req.params as { uploadId: string };
    const up = await db.upload.findUnique({ where: { id: uploadId } });
    if (!up || up.deletedAt) throw errors.notFound();
    if (up.ownerId !== user.id) {
      if (!up.tripId) throw errors.notFound();
      await requireMember(db, up.tripId, user.id);
      if (up.purpose === 'booking') throw errors.notFound(); // booking documents stay with their owner
    }
    return {
      url: await deps.storage.signedGet(up.objectKey, 120),
      mime: up.mime,
      expiresInSec: 120,
    };
  });

  app.delete('/api/v1/uploads/:uploadId', async (req) => {
    const user = await requireUser(deps, req);
    const { uploadId } = req.params as { uploadId: string };
    const up = await db.upload.findUnique({ where: { id: uploadId } });
    if (!up || up.ownerId !== user.id) throw errors.notFound();
    await deps.storage.remove(up.objectKey).catch(() => undefined);
    await db.upload.update({
      where: { id: up.id },
      data: { status: 'deleted', deletedAt: new Date(), extracted: undefined },
    });
    return { deleted: true };
  });
}

/** Very conservative text extraction: proposes values with low confidence; nothing is trusted until confirmed. */
export function extractFromText(text: string) {
  const fields: {
    field: string;
    value: string;
    confidence: 'low' | 'medium';
    needsConfirmation: true;
  }[] = [];
  const pnr = /\bPNR[:\s#-]*([0-9]{10})\b/i.exec(text);
  if (pnr)
    fields.push({
      field: 'bookingReference',
      value: pnr[1]!,
      confidence: 'medium',
      needsConfirmation: true,
    });
  const amount = /(?:₹|Rs\.?|INR)\s?([\d,]+(?:\.\d{1,2})?)/i.exec(text);
  if (amount)
    fields.push({
      field: 'amount',
      value: amount[1]!.replace(/,/g, ''),
      confidence: 'low',
      needsConfirmation: true,
    });
  const date =
    /\b(\d{1,2})[-/ ](Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[-/ ](\d{4})\b/i.exec(
      text,
    );
  if (date)
    fields.push({
      field: 'date',
      value: `${date[1]} ${date[2]} ${date[3]}`,
      confidence: 'low',
      needsConfirmation: true,
    });
  const time = /\b(?:dep(?:arture)?|departs?)[:\s]*([01]?\d|2[0-3]):([0-5]\d)\b/i.exec(text);
  if (time)
    fields.push({
      field: 'departureTime',
      value: `${time[1]!.padStart(2, '0')}:${time[2]}`,
      confidence: 'low',
      needsConfirmation: true,
    });
  const pax = /\b(\d+)\s*(?:passengers?|pax|adults?|travell?ers?)\b/i.exec(text);
  if (pax)
    fields.push({
      field: 'passengers',
      value: pax[1]!,
      confidence: 'low',
      needsConfirmation: true,
    });
  const mode = /\b(IRCTC|train|rail|coach\s+[A-Z]\d|berth)\b/i.test(text)
    ? 'train'
    : /\b(flight|airlines?|boarding|gate\s+\w+|IndiGo|Air India|Vistara|Akasa)\b/i.test(text)
      ? 'flight'
      : /\b(bus|redBus|Volvo|sleeper\s+bus|seat\s+no)\b/i.test(text)
        ? 'bus'
        : null;
  if (mode) fields.push({ field: 'mode', value: mode, confidence: 'low', needsConfirmation: true });
  const dur =
    /\b(?:duration|journey time|travel time)[:\s]*(\d{1,2})\s*h(?:ours?|rs?)?\s*(?:(\d{1,2})\s*m(?:in(?:utes?)?)?)?/i.exec(
      text,
    );
  if (dur)
    fields.push({
      field: 'durationMin',
      value: String(Number(dur[1]) * 60 + Number(dur[2] ?? 0)),
      confidence: 'low',
      needsConfirmation: true,
    });
  return {
    fields,
    note: 'Review every field. Nothing is added to your plan until you confirm it.',
  };
}

/** Hosts whose terms or technical measures do not allow third-party reading of posts. */
const RESTRICTED_HOSTS = [
  'instagram.com',
  'facebook.com',
  'fb.com',
  'tiktok.com',
  'x.com',
  'twitter.com',
  'threads.net',
  'linkedin.com',
  'pinterest.com',
  'snapchat.com',
];

/** Reduce an HTML page to its title and readable text (no scripts, styles or markup). */
const SKIP_CONTENT = new Set(['script', 'style', 'noscript', 'svg', 'template']);
const BREAK_TAGS = new Set(['br', 'p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function decodeEntities(s: string): string {
  const code = (n: number) =>
    Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
  return s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d{1,7});/g, (_, n) => code(Number(n)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, n) => code(parseInt(n, 16)));
}

/** Attributes of one tag's source (`<meta a="b" c='d'>`), parsed in a single linear pass. */
function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  let i = 1;
  while (i < tag.length && /[^\s/>]/.test(tag[i]!)) i++; // tag name
  while (i < tag.length) {
    while (i < tag.length && /[\s/]/.test(tag[i]!)) i++;
    const start = i;
    while (i < tag.length && /[^\s=/>]/.test(tag[i]!)) i++;
    const name = tag.slice(start, i).toLowerCase();
    if (!name) break;
    let value = '';
    if (tag[i] === '=') {
      i++;
      const q = tag[i];
      if (q === '"' || q === "'") {
        const end = tag.indexOf(q, i + 1);
        value = tag.slice(i + 1, end < 0 ? tag.length : end);
        i = end < 0 ? tag.length : end + 1;
      } else {
        const vs = i;
        while (i < tag.length && /[^\s>]/.test(tag[i]!)) i++;
        value = tag.slice(vs, i);
      }
    }
    if (!out.has(name)) out.set(name, value);
  }
  return out;
}

/**
 * Readable text and title of a fetched page. A single forward scan with indexOf, so hostile
 * markup cannot cause regex backtracking (a 512 KB page used to block the event loop for
 * seconds). Input is capped at 256 KB before any work.
 */
export function pageText(raw: string, contentType: string): { title: string; text: string } {
  if (!/html/i.test(contentType)) return { title: '', text: raw.slice(0, 50_000) };
  const html = raw.slice(0, 256 * 1024);
  const lower = html.toLowerCase();
  const metas = new Map<string, string>();
  let title = '';
  const parts: string[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) {
      parts.push(html.slice(i));
      break;
    }
    parts.push(html.slice(i, lt));
    if (lower.startsWith('<!--', lt)) {
      const end = lower.indexOf('-->', lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    const gt = html.indexOf('>', lt + 1);
    if (gt < 0) break;
    const tag = html.slice(lt, gt + 1);
    const m = /^<\/?\s*([a-z0-9]+)/i.exec(tag);
    const name = m?.[1]?.toLowerCase() ?? '';
    const closing = tag[1] === '/';
    i = gt + 1;
    if (!closing && SKIP_CONTENT.has(name)) {
      const end = lower.indexOf(`</${name}`, i);
      i = end < 0 ? html.length : lower.indexOf('>', end) + 1 || html.length;
      continue;
    }
    if (!closing && name === 'meta') {
      const a = attributes(tag);
      const key = (a.get('property') ?? a.get('name') ?? '').toLowerCase();
      if (key && a.has('content') && !metas.has(key)) metas.set(key, a.get('content')!);
    } else if (!closing && name === 'title' && !title) {
      const end = lower.indexOf('</title', i);
      title = html.slice(i, end < 0 ? Math.min(html.length, i + 400) : end);
    }
    parts.push(BREAK_TAGS.has(name) ? '\n' : ' ');
  }
  const heading = decodeEntities(metas.get('og:title') ?? title).trim();
  const description = decodeEntities(
    metas.get('og:description') ?? metas.get('description') ?? '',
  ).trim();
  const body = decodeEntities(parts.join(''))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]*/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return { title: heading.slice(0, 200), text: `${description}\n${body}`.slice(0, 50_000) };
}
