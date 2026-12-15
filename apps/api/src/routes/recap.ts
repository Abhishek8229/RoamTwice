import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { errors } from '@roamtwice/contracts';
import type { Prisma } from '@roamtwice/db';
import { balances, evaluate, type ExpenseEntry, type PlanDocument } from '@roamtwice/domain';
import {
  applyStoryEdits,
  buildRecap,
  MAX_ZOOM,
  MIN_ZOOM,
  withoutLegacyRoute,
  type Story,
} from '@roamtwice/story';
import { requireUser, type AppDeps, accountLimit } from '../context';
import { requireMember } from '../lib/access';
import { parse } from '../lib/http';
import { loadPrivateInputs, privateInputsFor } from '../services/privacy';
import { headOf } from '../services/revisions';

const CropSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  zoom: z.number().min(MIN_ZOOM).max(MAX_ZOOM),
});

const EditSchema = z.object({
  order: z.array(z.string().max(80)).max(60),
  slides: z
    .array(
      z.object({
        id: z.string().max(80),
        include: z.boolean(),
        caption: z.string().max(200),
        crop: CropSchema.nullable().optional(),
      }),
    )
    .max(60),
  presentation: z.object({ reducedMotion: z.boolean() }).optional(),
});

/** Private recap per traveler (F11). Only the owner sees, edits or renders their recap. */
export function recapRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db } = deps;
  const T = '/api/v1/trips/:tripId/recap';

  async function generate(tripId: string, userId: string): Promise<Story> {
    const m = await requireMember(db, tripId, userId);
    const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
    const branchId =
      trip.finalBranchId ??
      trip.lastOpenedBranch ??
      (await db.branch.findFirstOrThrow({ where: { tripId, kind: 'main' } })).id;
    const { doc } = await headOf(db, tripId, branchId);
    const priv = privateInputsFor(await loadPrivateInputs(db, deps.cipher, tripId), m.travelerId);
    const result = evaluate(doc as PlanDocument, priv);
    const actuals = await db.actualEvent.findMany({
      where: { tripId },
      orderBy: { observedAt: 'asc' },
    });
    const expenses = await db.expenseEntry.findMany({ where: { tripId } });
    const entries: ExpenseEntry[] = expenses.map((e) => ({
      id: e.id,
      kind: e.kind as ExpenseEntry['kind'],
      currency: e.currency,
      amountMinor: Number(e.amountMinor),
      payerId: e.payerId,
      split: e.split as unknown as ExpenseEntry['split'],
      toId: e.toId ?? undefined,
      at: e.occurredAt.toISOString(),
    }));
    const mine = balances(entries).find(
      (b) => b.travelerId === m.travelerId && b.currency === doc.currency,
    );
    const photos = await db.upload.findMany({
      where: { tripId, ownerId: userId, purpose: 'photo', status: 'ready', deletedAt: null },
      orderBy: { createdAt: 'asc' },
      take: 20,
    });
    return buildRecap({
      doc,
      result,
      travelerId: m.travelerId,
      actuals: actuals.map((a) => ({
        type: a.type,
        eventId: a.eventId,
        observedAt: a.observedAt.toISOString(),
        travelerId: a.travelerId,
      })),
      recordedShareMinor: mine && mine.shareMinor > 0 ? mine.shareMinor : null,
      photos: photos.map((p) => ({ id: p.id })),
      includeNames: true,
    });
  }

  const view = (r: {
    id: string;
    story: unknown;
    renderState: string;
    progress: number;
    renderError: string | null;
    expiresAt: Date | null;
    updatedAt: Date;
  }) => ({
    id: r.id,
    // Never hand back route legs saved before the private-place filter existed.
    story: withoutLegacyRoute(r.story as unknown as Story),
    renderState:
      r.renderState === 'ready' && r.expiresAt && r.expiresAt < new Date()
        ? 'expired'
        : r.renderState,
    progress: r.progress,
    renderError: r.renderError,
    expiresAt: r.expiresAt?.toISOString() ?? null,
    updatedAt: r.updatedAt.toISOString(),
  });

  app.get(T, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const r = await db.recap.findFirst({
      where: { tripId, ownerId: user.id },
      orderBy: { createdAt: 'desc' },
    });
    return { recap: r ? view(r) : null };
  });

  app.post(T, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    const fresh = await generate(tripId, user.id);
    const existing = await db.recap.findFirst({ where: { tripId, ownerId: user.id } });
    // Regenerating refreshes content from the trip but keeps the owner's photo crops and
    // reduced-motion choice (photo scenes keep their IDs across regenerations).
    const prev = existing ? (existing.story as unknown as Story) : null;
    const story: Story = prev
      ? applyStoryEdits(fresh, {
          order: fresh.slides.map((s) => s.id),
          slides: fresh.slides.map((s) => ({
            id: s.id,
            include: s.include,
            caption: s.caption,
            crop: prev.slides.find((p) => p.id === s.id)?.crop,
          })),
          presentation: prev.presentation,
        })
      : fresh;
    const r = existing
      ? await db.recap.update({
          where: { id: existing.id },
          data: {
            story: story as unknown as Prisma.InputJsonValue,
            renderState: 'none',
            renderKey: null,
            progress: 0,
          },
        })
      : await db.recap.create({
          data: { tripId, ownerId: user.id, story: story as unknown as Prisma.InputJsonValue },
        });
    return { recap: view(r) };
  });

  app.put(T, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const body = parse(EditSchema, req.body);
    const r = await db.recap.findFirst({ where: { tripId, ownerId: user.id } });
    if (!r) throw errors.notFound('Create the recap first');
    // Only order, include/exclude, captions, photo crops and reduced motion are editable;
    // content comes from the trip. Crops are ignored on scenes without a photo.
    const story = applyStoryEdits(r.story as unknown as Story, body);
    const updated = await db.recap.update({
      where: { id: r.id },
      data: {
        story: story as unknown as Prisma.InputJsonValue,
        renderState: r.renderState === 'rendering' ? r.renderState : 'none',
      },
    });
    return { recap: view(updated) };
  });

  app.post(
    `${T}/render`,
    { config: { rateLimit: accountLimit(deps, 6, '1 hour') } },
    async (req, reply) => {
      const user = await requireUser(deps, req);
      const { tripId } = req.params as { tripId: string };
      await requireMember(db, tripId, user.id);
      const r = await db.recap.findFirst({ where: { tripId, ownerId: user.id } });
      if (!r) throw errors.notFound('Create the recap first');
      if (r.renderState === 'queued' || r.renderState === 'rendering')
        return reply.status(202).send({ recap: view(r) });
      await deps.redis.del(`cancel:render:${r.id}`);
      const updated = await db.recap.update({
        where: { id: r.id },
        data: { renderState: 'queued', progress: 0, renderError: null },
      });
      await deps.queues.render.add(
        'recap',
        { recapId: r.id },
        {
          jobId: `${r.id}-${Date.now()}`,
          attempts: 2,
          backoff: { type: 'exponential', delay: 3000 },
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      );
      return reply.status(202).send({ recap: view(updated) });
    },
  );

  app.post(`${T}/render/cancel`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    const r = await db.recap.findFirst({ where: { tripId, ownerId: user.id } });
    if (!r) throw errors.notFound();
    await deps.redis.set(`cancel:render:${r.id}`, '1', 'EX', 3600);
    if (r.renderState === 'queued')
      await db.recap.update({ where: { id: r.id }, data: { renderState: 'cancelled' } });
    return { cancelling: true };
  });

  app.get(`${T}/video`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const r = await db.recap.findFirst({ where: { tripId, ownerId: user.id } });
    if (!r?.renderKey || r.renderState !== 'ready') throw errors.notFound('No video yet');
    if (r.expiresAt && r.expiresAt < new Date())
      throw errors.gone('This video expired. Render it again.');
    const download = (req.query as { download?: string }).download === '1';
    return {
      url: await deps.storage.signedGet(
        r.renderKey,
        300,
        download ? 'roamtwice-recap.mp4' : undefined,
      ),
      expiresInSec: 300,
    };
  });
}
