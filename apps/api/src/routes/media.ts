import type { FastifyInstance } from 'fastify';
import { errors } from '@roamtwice/contracts';
import { randomUUID } from 'node:crypto';
import { requireUser, type AppDeps } from '../context';
import { requireMember } from '../lib/access';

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

export function mediaRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db } = deps;

  app.post(
    '/api/v1/trips/:tripId/uploads/intent',
    { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } } },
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
      if (!bytes || bytes <= 0 || bytes > rule.max)
        throw errors.badRequest(`File is too large (limit ${Math.round(rule.max / 1048576)} MB)`);
      if (!['booking', 'photo'].includes(purpose ?? ''))
        throw errors.badRequest('Unknown upload purpose');
      const objectKey = `uploads/${tripId}/${randomUUID()}`;
      const up = await db.upload.create({
        data: { tripId, ownerId: user.id, objectKey, purpose: purpose!, mime: mime!, bytes },
      });
      const url = await deps.storage.signedPut(objectKey, mime!, 300);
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
    if (!Buffer.isBuffer(body) || body.length === 0 || body.length > ALLOWED[up.mime]!.max)
      throw errors.badRequest('Upload body missing or too large');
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
    const rule = ALLOWED[up.mime]!;
    const ok = body.length <= rule.max && rule.magic(body);
    if (!ok) {
      await deps.storage.remove(up.objectKey).catch(() => undefined);
      await db.upload.update({
        where: { id: up.id },
        data: { status: 'rejected', deletedAt: new Date() },
      });
      throw errors.badRequest('The file content does not match its type. It was discarded.');
    }
    // Text confirmations get a conservative extraction; every money/date/passenger field must be confirmed by the traveler.
    const extracted =
      up.mime === 'text/plain'
        ? extractFromText(body.toString('utf8').slice(0, 20000))
        : {
            fields: [],
            note: 'Automatic extraction is not available for this file type. Enter the details manually.',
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
  });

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
