import type { FastifyInstance } from 'fastify';
import { errors, SyncSchema } from '@roamtwice/contracts';
import type { Prisma } from '@roamtwice/db';
import {
  suggestPreferenceUpdates,
  type LearnablePrefs,
  type PlanDocument,
} from '@roamtwice/domain';
import { requireUser, type AppDeps, accountLimit } from '../context';
import { requireMember } from '../lib/access';
import { parse } from '../lib/http';
import { syncCommands } from '../lib/metrics';
import { evaluateFor } from '../services/evaluation';
import { emit } from '../services/outbox';
import { loadPrivateInputs, sanitizeDocFor } from '../services/privacy';
import { headOf, summarize } from '../services/revisions';
import { recordExpense, travelerIdsOf } from './money';
import { tripWeather } from '../services/weather';

/** Travel Mode (F10): offline pack, idempotent command replay, location grants, checklist. */
export function travelRoutes(app: FastifyInstance, deps: AppDeps, kick: () => void) {
  const { db } = deps;
  const T = '/api/v1/trips/:tripId';

  async function activeBranch(tripId: string) {
    const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
    return (
      trip.finalBranchId ??
      trip.lastOpenedBranch ??
      (await db.branch.findFirstOrThrow({ where: { tripId, kind: 'main' } })).id
    );
  }

  /** Weather at the centre of the trip's public places (never a private home). */
  async function weatherFor(doc: PlanDocument) {
    const pts = doc.places.filter((p) => !p.private && p.kind !== 'home' && p.kind !== 'city');
    const use = pts.length ? pts : doc.places.filter((p) => !p.private);
    if (!use.length) return { mode: deps.env.WEATHER_MODE, days: [] };
    const at: [number, number] = [
      use.reduce((a, p) => a + p.lngLat[0], 0) / use.length,
      use.reduce((a, p) => a + p.lngLat[1], 0) / use.length,
    ];
    return tripWeather(
      deps.env,
      deps.redis,
      at,
      doc.days.map((d) => d.date),
    );
  }

  /** Compact snapshot for offline use: only data this member may see, with its revision date. */
  app.get(`${T}/offline-pack`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    const m = await requireMember(db, tripId, user.id);
    const branchId = await activeBranch(tripId);
    const { head, doc } = await headOf(db, tripId, branchId);
    const priv = await loadPrivateInputs(db, deps.cipher, tripId);
    const [actuals, checklist, members, trip] = await Promise.all([
      db.actualEvent.findMany({ where: { tripId }, orderBy: { observedAt: 'asc' } }),
      db.checklistItem.findMany({ where: { tripId, OR: [{ userId: null }, { userId: user.id }] } }),
      db.tripMember.findMany({
        where: { tripId, removedAt: null },
        include: { user: { select: { name: true } } },
      }),
      db.trip.findUniqueOrThrow({ where: { id: tripId } }),
    ]);
    const weather = await weatherFor(doc).catch(() => null);
    return {
      packVersion: 1,
      generatedAt: new Date().toISOString(),
      userId: user.id,
      tripId,
      title: trip.title,
      status: trip.status,
      seq: trip.seq,
      branchId,
      revision: summarize(head),
      me: { travelerId: m.travelerId, role: m.role },
      document: sanitizeDocFor(doc, m.travelerId),
      evaluation: evaluateFor(doc, priv, m.travelerId),
      actuals: actuals.map((a) => ({
        id: a.id,
        clientId: a.clientId,
        travelerId: a.travelerId,
        type: a.type,
        eventId: a.eventId,
        observedAt: a.observedAt.toISOString(),
        source: a.source,
        payload: a.payload,
      })),
      checklist: checklist.map((c) => ({
        clientId: c.clientId,
        label: c.label,
        kind: c.kind,
        doneAt: c.doneAt?.toISOString() ?? null,
        dueAt: c.dueAt?.toISOString() ?? null,
      })),
      // Authorised contact detail: member display names only (no emails or phone numbers).
      contacts: members.map((x) => ({ travelerId: x.travelerId, name: x.user.name })),
      // Last known forecast, with its retrieval time, so it can be shown honestly offline.
      weather,
      purgeAfter: new Date(Date.now() + 30 * 864e5).toISOString(),
    };
  });

  /**
   * Replay offline commands. Each has a client ID; the same ID is applied at most once.
   * Results: applied | duplicate | rejected (with reason, kept visible on the device).
   */
  app.post(
    `${T}/sync`,
    { config: { rateLimit: accountLimit(deps, 60, '1 minute') } },
    async (req) => {
      const user = await requireUser(deps, req);
      const { tripId } = req.params as { tripId: string };
      const m = await requireMember(db, tripId, user.id); // permissions rechecked on every replay
      const body = parse(SyncSchema, req.body);
      const travelers = await travelerIdsOf(db, tripId);
      const branchId = await activeBranch(tripId);
      const { head, doc } = await headOf(db, tripId, branchId);
      const eventIds = new Set((doc as PlanDocument).events.map((e) => e.id));
      const receipts: {
        clientId: string;
        result: 'applied' | 'duplicate' | 'rejected';
        reason?: string;
      }[] = [];
      for (const cmd of body.commands) {
        try {
          if (m.role === 'viewer') throw errors.forbidden('Viewers cannot record trip activity');
          if (cmd.type === 'expense.add') {
            const r = await recordExpense(
              db,
              tripId,
              m,
              { ...cmd.payload, clientId: cmd.clientId },
              travelers,
            );
            receipts.push({
              clientId: cmd.clientId,
              result: r.duplicate ? 'duplicate' : 'applied',
            });
          } else if (cmd.type === 'checklist.toggle') {
            const item = await db.checklistItem.findUnique({
              where: { tripId_clientId: { tripId, clientId: cmd.payload.itemClientId } },
            });
            if (item)
              await db.checklistItem.update({
                where: { id: item.id },
                data: { doneAt: cmd.payload.done ? new Date() : null },
              });
            else
              await db.checklistItem.create({
                data: {
                  tripId,
                  clientId: cmd.payload.itemClientId,
                  userId: user.id,
                  label: cmd.payload.label ?? 'Item',
                  doneAt: cmd.payload.done ? new Date() : null,
                },
              });
            receipts.push({ clientId: cmd.clientId, result: 'applied' });
          } else {
            const p = cmd.payload as {
              eventId?: string;
              observedAt: string;
              note?: string;
              minutes?: number;
            };
            if (p.eventId && !eventIds.has(p.eventId)) {
              receipts.push({
                clientId: cmd.clientId,
                result: 'rejected',
                reason: 'That stop is no longer in the current plan',
              });
              continue;
            }
            const exists = await db.actualEvent.findUnique({
              where: { tripId_clientId: { tripId, clientId: cmd.clientId } },
            });
            if (exists) {
              receipts.push({ clientId: cmd.clientId, result: 'duplicate' });
              continue;
            }
            await db.$transaction(async (tx) => {
              await tx.actualEvent.create({
                data: {
                  tripId,
                  clientId: cmd.clientId,
                  travelerId: m.travelerId,
                  type: cmd.type.replace('actual.', ''),
                  eventId: p.eventId,
                  observedAt: new Date(p.observedAt),
                  source: 'manual',
                  payload: { note: p.note, minutes: p.minutes } as Prisma.InputJsonValue,
                  createdBy: user.id,
                },
              });
              await emit(tx, tripId, 'actual.recorded', {
                travelerId: m.travelerId,
                type: cmd.type,
              });
            });
            receipts.push({ clientId: cmd.clientId, result: 'applied' });
          }
          syncCommands.inc({ result: receipts[receipts.length - 1]!.result });
        } catch (err) {
          receipts.push({
            clientId: cmd.clientId,
            result: 'rejected',
            reason: (err as Error).message,
          });
          syncCommands.inc({ result: 'rejected' });
        }
      }
      kick();
      const trip = await db.trip.findUniqueOrThrow({
        where: { id: tripId },
        select: { seq: true },
      });
      return {
        receipts,
        headRevision: head.number,
        stale: body.baseRevision !== undefined && body.baseRevision !== head.number,
        seq: trip.seq,
      };
    },
  );

  app.get(`${T}/actuals`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const rows = await db.actualEvent.findMany({
      where: { tripId },
      orderBy: { observedAt: 'asc' },
    });
    return {
      items: rows.map((a) => ({
        id: a.id,
        clientId: a.clientId,
        travelerId: a.travelerId,
        type: a.type,
        eventId: a.eventId,
        observedAt: a.observedAt.toISOString(),
        source: a.source,
        payload: a.payload,
      })),
    };
  });

  /** Retroactive correction is a new audited record; originals stay. */
  app.post(`${T}/actuals/:actualId/correct`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId, actualId } = req.params as { tripId: string; actualId: string };
    const m = await requireMember(db, tripId, user.id, 'editor');
    const orig = await db.actualEvent.findFirst({ where: { id: actualId, tripId } });
    if (!orig) throw errors.notFound();
    if (orig.travelerId !== m.travelerId)
      throw errors.forbidden('You can only correct your own observations');
    const { observedAt, note, clientId } = (req.body ?? {}) as {
      observedAt?: string;
      note?: string;
      clientId?: string;
    };
    if (!clientId || !observedAt) throw errors.badRequest('clientId and observedAt are required');
    await db.actualEvent.upsert({
      where: { tripId_clientId: { tripId, clientId } },
      create: {
        tripId,
        clientId,
        travelerId: m.travelerId,
        type: 'correction',
        eventId: orig.eventId,
        observedAt: new Date(observedAt),
        payload: { corrects: orig.id, note },
        createdBy: user.id,
      },
      update: {},
    });
    await db.auditEvent.create({
      data: { actorId: user.id, tripId, action: 'actual.correct', target: orig.id },
    });
    return { corrected: true };
  });

  // Location sharing: off by default, explicit expiry, obvious stop.
  /**
   * Post-trip learning (F08): compare this member's plan with what they recorded and queue specific
   * preference suggestions on their profile. Nothing changes until they accept one in Settings.
   */
  app.post(`${T}/me/learn`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    const m = await requireMember(db, tripId, user.id);
    const profile = await db.travelerProfile.upsert({
      where: { userId: user.id },
      create: { userId: user.id },
      update: {},
    });
    if (!profile.personalization) return { personalization: false, suggestions: [] };
    const branchId = await activeBranch(tripId);
    const { doc } = await headOf(db, tripId, branchId);
    const priv = await loadPrivateInputs(db, deps.cipher, tripId);
    const evaluation = evaluateFor(doc, priv, m.travelerId);
    const actuals = await db.actualEvent.findMany({
      where: { tripId, travelerId: m.travelerId },
      orderBy: { observedAt: 'asc' },
    });
    const prefs = (profile.preferences ?? {}) as LearnablePrefs;
    const fresh = suggestPreferenceUpdates({
      tripId,
      travelerId: m.travelerId,
      events: evaluation.events,
      actuals: actuals.map((a) => ({
        type: a.type,
        eventId: a.eventId,
        minutes: (a.payload as { minutes?: number } | null)?.minutes ?? null,
      })),
      current: prefs,
    });
    // One pending suggestion per field; a newer trip replaces an older pending one. A declined
    // suggestion is remembered so the same trip never proposes it again.
    const existing = (profile.suggestions ?? []) as {
      id: string;
      field: string;
      status?: string;
    }[];
    const declined = new Set(existing.filter((s) => s.status === 'declined').map((s) => s.id));
    const proposed = fresh.filter((f) => !declined.has(f.id));
    const suggestions = [
      ...existing.filter(
        (s) => s.status === 'declined' || !proposed.some((f) => f.field === s.field),
      ),
      ...proposed,
    ];
    await db.travelerProfile.update({
      where: { userId: user.id },
      data: { suggestions: suggestions as unknown as Prisma.InputJsonValue },
    });
    await db.auditEvent.create({
      data: {
        actorId: user.id,
        tripId,
        action: 'profile.learn',
        detail: { proposed: proposed.map((f) => f.field) },
      },
    });
    return { personalization: true, suggestions: proposed };
  });

  /** Daily weather near the trip's places (fixture, live Open-Meteo, or disabled). */
  app.get(`${T}/weather`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const branchId = await activeBranch(tripId);
    const { doc } = await headOf(db, tripId, branchId);
    return weatherFor(doc);
  });

  app.post(`${T}/location-grants`, async (req, reply) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const { hours } = (req.body ?? {}) as { hours?: number };
    const h = Math.min(Math.max(Number(hours ?? 2), 0.25), 24);
    await db.locationGrant.updateMany({
      where: { tripId, userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    const g = await db.locationGrant.create({
      data: { tripId, userId: user.id, expiresAt: new Date(Date.now() + h * 3600e3) },
    });
    await db.consent.create({ data: { userId: user.id, kind: 'location_sharing', scope: tripId } });
    await db.$transaction(async (tx) => emit(tx, tripId, 'grant.changed', { active: true }));
    kick();
    return reply.status(201).send({ id: g.id, expiresAt: g.expiresAt.toISOString() });
  });

  app.delete(`${T}/location-grants`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    await db.locationGrant.updateMany({
      where: { tripId, userId: user.id, revokedAt: null },
      data: { revokedAt: new Date(), lastLat: null, lastLng: null },
    });
    await db.consent.updateMany({
      where: { userId: user.id, kind: 'location_sharing', scope: tripId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await db.$transaction(async (tx) => emit(tx, tripId, 'grant.changed', { active: false }));
    kick();
    return { stopped: true };
  });

  app.post(
    `${T}/location`,
    { config: { rateLimit: accountLimit(deps, 120, '1 minute') } },
    async (req) => {
      const user = await requireUser(deps, req);
      const { tripId } = req.params as { tripId: string };
      await requireMember(db, tripId, user.id);
      const { lng, lat } = (req.body ?? {}) as { lng?: number; lat?: number };
      if (
        typeof lng !== 'number' ||
        typeof lat !== 'number' ||
        Math.abs(lng) > 180 ||
        Math.abs(lat) > 90
      )
        throw errors.badRequest('Invalid position');
      const g = await db.locationGrant.findFirst({
        where: { tripId, userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } },
      });
      if (!g) throw errors.forbidden('Location sharing is off or has expired');
      await db.locationGrant.update({
        where: { id: g.id },
        data: { lastLng: lng, lastLat: lat, lastAt: new Date() },
      });
      return { ok: true, expiresAt: g.expiresAt.toISOString() };
    },
  );

  app.get(`${T}/group-status`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const [members, grants, actuals] = await Promise.all([
      db.tripMember.findMany({
        where: { tripId, removedAt: null },
        include: { user: { select: { name: true } } },
      }),
      db.locationGrant.findMany({
        where: { tripId, revokedAt: null, expiresAt: { gt: new Date() } },
      }),
      db.actualEvent.findMany({ where: { tripId }, orderBy: { observedAt: 'desc' }, take: 200 }),
    ]);
    return {
      items: members.map((mm) => {
        const g = grants.find((x) => x.userId === mm.userId);
        const last = actuals.find((a) => a.travelerId === mm.travelerId);
        return {
          travelerId: mm.travelerId,
          name: mm.user.name,
          sharing: !!g,
          position:
            g?.lastLat != null
              ? { lng: g.lastLng, lat: g.lastLat, at: g.lastAt?.toISOString() }
              : null,
          sharingUntil: g?.expiresAt.toISOString() ?? null,
          lastCheckIn: last
            ? { type: last.type, eventId: last.eventId, at: last.observedAt.toISOString() }
            : null,
        };
      }),
    };
  });

  app.post(`${T}/checklist`, async (req, reply) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id, 'editor');
    const { clientId, label, kind, dueAt, shared } = (req.body ?? {}) as {
      clientId?: string;
      label?: string;
      kind?: string;
      dueAt?: string;
      shared?: boolean;
    };
    if (!clientId || !label || label.length > 200)
      throw errors.badRequest('clientId and label are required');
    const item = await db.checklistItem.upsert({
      where: { tripId_clientId: { tripId, clientId } },
      create: {
        tripId,
        clientId,
        label,
        kind: kind ?? 'packing',
        dueAt: dueAt ? new Date(dueAt) : null,
        userId: shared ? null : user.id,
      },
      update: {},
    });
    return reply.status(201).send({ id: item.id });
  });

  /** Calendar export (ICS) of the active plan — works where background notifications don't. */
  app.get(`${T}/calendar.ics`, async (req, reply) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    const m = await requireMember(db, tripId, user.id);
    const branchId = await activeBranch(tripId);
    const { doc } = await headOf(db, tripId, branchId);
    const ev = evaluateFor(doc, { budgets: {} }, m.travelerId);
    const fmt = (t: number) =>
      new Date(t)
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}/, '');
    const esc = (s: string) => s.replace(/[\\,;]/g, (x) => `\\${x}`).replace(/\n/g, '\\n');
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//RoamTwice//Trip//EN'];
    for (const e of ev.events) {
      if (e.status !== 'scheduled' || !e.attendees.includes(m.travelerId) || e.kind === 'rest')
        continue;
      lines.push(
        'BEGIN:VEVENT',
        `UID:${tripId}-${e.id}@roamtwice`,
        `DTSTAMP:${fmt(Date.now())}`,
        `DTSTART:${fmt(e.start)}`,
        `DTEND:${fmt(Math.max(e.end, e.start + 60000))}`,
        `SUMMARY:${esc(e.title)}`,
        ...(e.fixed
          ? [
              'BEGIN:VALARM',
              'TRIGGER:-PT60M',
              'ACTION:DISPLAY',
              `DESCRIPTION:${esc(e.title)} in 1 hour`,
              'END:VALARM',
            ]
          : []),
        'END:VEVENT',
      );
    }
    lines.push('END:VCALENDAR');
    reply
      .header('content-type', 'text/calendar; charset=utf-8')
      .header('content-disposition', 'attachment; filename="roamtwice-trip.ics"');
    return lines.join('\r\n');
  });
}
