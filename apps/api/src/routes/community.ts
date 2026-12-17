import type { FastifyInstance } from 'fastify';
import { errors, ForkSchema, PublishSchema, ReportSchema } from '@roamtwice/contracts';
import type { Prisma } from '@roamtwice/db';
import { evaluate, type PlanDocument } from '@roamtwice/domain';
import { randomToken } from '../lib/crypto';
import {
  requireOwnerAccount,
  currentUser,
  requireUser,
  type AppDeps,
  accountLimit,
} from '../context';
import { requireMember } from '../lib/access';
import { parse } from '../lib/http';
import { sanitizeForPublic } from '../services/privacy';
import { createTrip } from '../services/trips';
import { isModerator } from '../lib/moderation';

function seasonOf(date: string | undefined): string {
  const m = date ? Number(date.slice(5, 7)) : 0;
  if ([12, 1, 2].includes(m)) return 'winter';
  if ([3, 4, 5].includes(m)) return 'spring';
  if ([6, 7, 8, 9].includes(m)) return 'monsoon';
  return m ? 'autumn' : 'unknown';
}

function priceBandOf(doc: PlanDocument): string {
  const r = evaluate(doc, { budgets: {} });
  const per = r.participants.length ? r.groupCostMinor / r.participants.length / 100 : 0;
  return per < 5000 ? 'under-5k' : per < 10000 ? '5k-10k' : per < 20000 ? '10k-20k' : '20k-plus';
}

/** Build exactly what will be public. The publisher previews this before publishing. */
export function publicSnapshot(
  doc: PlanDocument,
  include: { costs: boolean; routes: boolean; notes: boolean },
) {
  const s = sanitizeForPublic(doc);
  return {
    ...s,
    charges: include.costs
      ? s.charges.map((c) => ({
          ...c,
          provenance: {
            label: 'estimated' as const,
            source: 'Shared by a traveler; re-check before booking',
          },
        }))
      : [],
    routes: include.routes ? s.routes : [],
    levers: [],
  };
}

export function communityRoutes(app: FastifyInstance, deps: AppDeps, _kick: () => void) {
  const { db } = deps;

  app.post('/api/v1/trips/:tripId/publications/preview', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id, 'organizer');
    const body = parse(PublishSchema, req.body);
    const rev = await db.revision.findFirst({ where: { id: body.revisionId, tripId } });
    if (!rev) throw errors.notFound('Revision not found');
    const snapshot = publicSnapshot(rev.document as unknown as PlanDocument, body.include);
    return {
      snapshot,
      excluded: [
        'Private budgets',
        'Home locations',
        'Booking references',
        'Comments and votes',
        'Traveler names and contacts',
        'Photos without approval',
        'Live locations',
      ],
    };
  });

  app.post(
    '/api/v1/trips/:tripId/publications',
    { config: { rateLimit: accountLimit(deps, 10, '1 hour') } },
    async (req, reply) => {
      const user = await requireUser(deps, req);
      const { tripId } = req.params as { tripId: string };
      await requireMember(db, tripId, user.id, 'organizer');
      const body = parse(PublishSchema, req.body);
      const rev = await db.revision.findFirst({ where: { id: body.revisionId, tripId } });
      if (!rev) throw errors.notFound('Revision not found');
      const doc = rev.document as unknown as PlanDocument;
      const snapshot = publicSnapshot(doc, body.include);
      const pub = await db.publication.create({
        data: {
          slug: randomToken(9),
          tripId,
          revisionId: rev.id,
          publisherId: user.id,
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
          title: doc.title.slice(0, 120),
          region: body.region,
          season: seasonOf(doc.days[0]?.date),
          priceBand: priceBandOf(doc),
          durationDays: doc.days.length,
          interests: body.interests,
          expiresAt: new Date(Date.now() + body.expiresInDays * 864e5),
        },
      });
      await db.auditEvent.create({
        data: { actorId: user.id, tripId, action: 'publication.create', target: pub.id },
      });
      return reply.status(201).send({
        id: pub.id,
        slug: pub.slug,
        url: `${deps.env.NEXT_PUBLIC_APP_URL}/p/${pub.slug}`,
        expiresAt: pub.expiresAt?.toISOString(),
      });
    },
  );

  app.get('/api/v1/trips/:tripId/publications', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const rows = await db.publication.findMany({
      where: { tripId },
      orderBy: { createdAt: 'desc' },
    });
    return {
      items: rows.map((p) => ({
        id: p.id,
        slug: p.slug,
        status: p.status,
        title: p.title,
        expiresAt: p.expiresAt?.toISOString() ?? null,
        createdAt: p.createdAt.toISOString(),
      })),
    };
  });

  app.delete('/api/v1/publications/:pubId', async (req) => {
    const user = await requireUser(deps, req);
    const { pubId } = req.params as { pubId: string };
    const pub = await db.publication.findUnique({ where: { id: pubId } });
    if (!pub) throw errors.notFound();
    await requireMember(db, pub.tripId, user.id, 'organizer');
    await db.publication.update({ where: { id: pubId }, data: { status: 'unpublished' } });
    await db.auditEvent.create({
      data: {
        actorId: user.id,
        tripId: pub.tripId,
        action: 'publication.unpublish',
        target: pub.id,
      },
    });
    return {
      unpublished: true,
      note: 'Copies other people already downloaded or forked are not affected.',
    };
  });

  const live = () => ({
    status: 'published',
    OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
  });

  app.get('/api/v1/public/plans', async (req) => {
    const q = req.query as {
      region?: string;
      season?: string;
      price?: string;
      days?: string;
      interest?: string;
      cursor?: string;
    };
    const rows = await db.publication.findMany({
      where: {
        status: 'published',
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        ...(q.region
          ? { region: { contains: q.region.slice(0, 60), mode: 'insensitive' as const } }
          : {}),
        ...(q.season ? { season: q.season } : {}),
        ...(q.price ? { priceBand: q.price } : {}),
        ...(q.days ? { durationDays: Number(q.days) } : {}),
        ...(q.interest ? { interests: { has: q.interest } } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 30,
      select: {
        id: true,
        slug: true,
        title: true,
        region: true,
        season: true,
        priceBand: true,
        durationDays: true,
        interests: true,
        createdAt: true,
        _count: { select: { bookmarks: true } },
      },
    });
    return {
      items: rows.map((r) => ({
        ...r,
        bookmarks: r._count.bookmarks,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  });

  app.get('/api/v1/public/plans/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const pub = await db.publication.findUnique({ where: { slug } });
    if (!pub || pub.status === 'removed') throw errors.notFound('This plan is not available');
    if (pub.status !== 'published' || (pub.expiresAt && pub.expiresAt < new Date()))
      throw errors.gone('This shared plan was unpublished or has expired');
    const user = await currentUser(deps, req).catch(() => null);
    const bookmarked = user
      ? !!(await db.bookmark.findUnique({
          where: { publicationId_userId: { publicationId: pub.id, userId: user.id } },
        }))
      : false;
    reply.header('cache-control', 'no-store');
    return {
      slug: pub.slug,
      title: pub.title,
      region: pub.region,
      season: pub.season,
      priceBand: pub.priceBand,
      durationDays: pub.durationDays,
      interests: pub.interests,
      snapshot: pub.snapshot,
      bookmarked,
      publishedAt: pub.createdAt.toISOString(),
    };
  });

  app.post(
    '/api/v1/public/plans/:slug/fork',
    { config: { rateLimit: accountLimit(deps, 10, '1 hour') } },
    async (req, reply) => {
      const user = await requireOwnerAccount(deps, req);
      const { slug } = req.params as { slug: string };
      const pub = await db.publication.findFirst({ where: { slug, ...live() } });
      if (!pub) throw errors.gone('This shared plan is no longer available');
      const snap = pub.snapshot as unknown as PlanDocument;
      const body = parse(ForkSchema, req.body ?? {});
      // Move the plan to the forker's dates: every day keeps its position, weekday rules and
      // opening hours are then re-evaluated on the new dates by the engine.
      const first = snap.days[0]?.date;
      const shift =
        body.startDate && first
          ? Math.round(
              (Date.parse(`${body.startDate}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) /
                864e5,
            )
          : 0;
      const moved = (d: string) =>
        new Date(Date.parse(`${d}T00:00:00Z`) + shift * 864e5).toISOString().slice(0, 10);
      // A fork is a new private plan: new traveler inputs, every fact downgraded until re-checked.
      const doc: PlanDocument = {
        ...snap,
        id: `plan-${randomToken(6)}`,
        title: `${pub.title} (forked)`,
        sample: false,
        days: snap.days.map((d) => ({ ...d, date: moved(d.date) })),
        travelers: [
          {
            id: 't-me',
            name: user.name,
            originPlaceId:
              snap.travelers[0]?.originPlaceId ?? snap.places[0]?.id ?? 'origin-hidden',
            color: '#ff6b4a',
          },
        ],
        events: snap.events.map((e) => ({
          ...e,
          attendees: ['t-me'],
          provenance: { label: 'estimated', source: 'Copied from a public plan — re-check' },
        })),
        charges: snap.charges.map((c) => ({
          ...c,
          beneficiaries: ['t-me'],
          status: 'estimate',
          provenance: { label: 'estimated', source: 'Copied from a public plan — re-check' },
        })),
      };
      const created = await createTrip(db, user, doc, {
        forkedFromPubId: pub.id,
        ownerTravelerId: 't-me',
      });
      const result = evaluate(doc, { budgets: {} });
      return reply.status(201).send({
        ...created,
        dates: {
          from: doc.days[0]?.date ?? null,
          to: doc.days.at(-1)?.date ?? null,
          shiftDays: shift,
        },
        issues: result.issues.length,
        recheck: ['Dates', 'Prices', 'Opening hours', 'Your origin and budget'],
      });
    },
  );

  app.post('/api/v1/public/plans/:slug/bookmark', async (req) => {
    const user = await requireUser(deps, req);
    const { slug } = req.params as { slug: string };
    const pub = await db.publication.findFirst({ where: { slug, ...live() } });
    if (!pub) throw errors.notFound();
    await db.bookmark.upsert({
      where: { publicationId_userId: { publicationId: pub.id, userId: user.id } },
      create: { publicationId: pub.id, userId: user.id },
      update: {},
    });
    return { bookmarked: true };
  });

  app.delete('/api/v1/public/plans/:slug/bookmark', async (req) => {
    const user = await requireUser(deps, req);
    const { slug } = req.params as { slug: string };
    const pub = await db.publication.findUnique({ where: { slug } });
    if (pub) await db.bookmark.deleteMany({ where: { publicationId: pub.id, userId: user.id } });
    return { bookmarked: false };
  });

  app.post(
    '/api/v1/public/plans/:slug/report',
    { config: { rateLimit: accountLimit(deps, 10, '1 hour') } },
    async (req, reply) => {
      const user = await requireUser(deps, req);
      const { slug } = req.params as { slug: string };
      const body = parse(ReportSchema, req.body);
      const pub = await db.publication.findUnique({ where: { slug } });
      if (!pub) throw errors.notFound();
      await db.report.create({
        data: {
          publicationId: pub.id,
          reporterId: user.id,
          reason: body.reason,
          details: body.details,
        },
      });
      return reply.status(201).send({ reported: true });
    },
  );

  app.get('/api/v1/moderation/reports', async (req) => {
    const user = await requireUser(deps, req);
    if (!isModerator(user.email)) throw errors.notFound();
    const rows = await db.report.findMany({
      where: { status: 'open' },
      include: {
        publication: { select: { slug: true, title: true, status: true, createdAt: true } },
      },
      orderBy: { createdAt: 'asc' },
      take: 100,
    });
    return { items: rows };
  });

  app.post('/api/v1/moderation/reports/:reportId', async (req) => {
    const user = await requireUser(deps, req);
    if (!isModerator(user.email)) throw errors.notFound();
    const { reportId } = req.params as { reportId: string };
    const { action } = (req.body ?? {}) as { action?: 'hide' | 'dismiss' };
    const rep = await db.report.findUnique({ where: { id: reportId } });
    if (!rep || (action !== 'hide' && action !== 'dismiss'))
      throw errors.badRequest('Choose hide or dismiss');
    if (rep.status !== 'open') return { done: true, alreadyResolved: true };
    await db.$transaction([
      db.report.update({
        where: { id: reportId },
        data: {
          status: action === 'hide' ? 'actioned' : 'dismissed',
          resolvedAt: new Date(),
          resolvedById: user.id,
          action,
        },
      }),
      ...(action === 'hide'
        ? [db.publication.update({ where: { id: rep.publicationId }, data: { status: 'removed' } })]
        : []),
      db.auditEvent.create({
        data: { actorId: user.id, action: `moderation.${action}`, target: rep.publicationId },
      }),
    ]);
    return { done: true };
  });
}
