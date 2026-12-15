import type { FastifyInstance } from 'fastify';
import { ProfilePatchSchema } from '@roamtwice/contracts';
import type { Prisma } from '@roamtwice/db';
import { requireUser, type AppDeps } from '../context';
import { parse } from '../lib/http';
import { isModerator } from '../lib/moderation';

export function meRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db } = deps;

  app.get('/api/v1/me', async (req) => {
    const user = await requireUser(deps, req);
    const profile = await db.travelerProfile.upsert({
      where: { userId: user.id },
      create: { userId: user.id },
      update: {},
    });
    const sessions = await db.session.count({
      where: { userId: user.id, expiresAt: { gt: new Date() } },
    });
    return { user, profile, activeSessions: sessions, moderator: isModerator(user.email) };
  });

  app.patch('/api/v1/me/profile', async (req) => {
    const user = await requireUser(deps, req);
    const body = parse(ProfilePatchSchema, req.body);
    const data = {
      ...body,
      preferences: body.preferences as Prisma.InputJsonValue | undefined,
      // Opting out of personalisation discards pending learned suggestions.
      ...(body.personalization === false ? { suggestions: [] as Prisma.InputJsonValue } : {}),
    };
    const profile = await db.travelerProfile.upsert({
      where: { userId: user.id },
      create: { userId: user.id, ...data },
      update: data,
    });
    await db.auditEvent.create({
      data: { actorId: user.id, action: 'profile.update', detail: { fields: Object.keys(body) } },
    });
    return { profile };
  });

  /** Reset learned/explicit preferences to defaults (F08 reset). */
  app.post('/api/v1/me/profile/reset', async (req) => {
    const user = await requireUser(deps, req);
    const profile = await db.travelerProfile.upsert({
      where: { userId: user.id },
      create: { userId: user.id },
      update: { preferences: {}, suggestions: [] },
    });
    return { profile };
  });

  /** Accept or decline a learned preference suggestion. Declining leaves preferences untouched. */
  app.post('/api/v1/me/profile/suggestions/:id', async (req) => {
    const user = await requireUser(deps, req);
    const { id } = req.params as { id: string };
    const { decision } = (req.body ?? {}) as { decision?: 'accept' | 'decline' };
    const profile = await db.travelerProfile.upsert({
      where: { userId: user.id },
      create: { userId: user.id },
      update: {},
    });
    const suggestions =
      (profile.suggestions as { id: string; field: string; value: unknown; status?: string }[]) ??
      [];
    const s = suggestions.find((x) => x.id === id && x.status !== 'declined');
    if (!s) return { profile };
    // Declined suggestions are remembered (so the same trip never re-proposes them) but never applied.
    const rest =
      decision === 'accept'
        ? suggestions.filter((x) => x.id !== id)
        : suggestions.map((x) =>
            x.id === id ? { ...x, status: 'declined', decidedAt: new Date().toISOString() } : x,
          );
    const preferences =
      decision === 'accept'
        ? { ...(profile.preferences as object), [s.field]: s.value }
        : profile.preferences;
    const updated = await db.travelerProfile.update({
      where: { userId: user.id },
      data: {
        suggestions: rest as Prisma.InputJsonValue,
        preferences: preferences as Prisma.InputJsonValue,
      },
    });
    return { profile: updated };
  });

  app.post('/api/v1/me/sessions/revoke-others', async (req) => {
    const user = await requireUser(deps, req);
    const current = req.headers.cookie?.match(/roamtwice\.session_token=([^;.]+)/)?.[1];
    const res = await db.session.deleteMany({
      where: { userId: user.id, ...(current ? { NOT: { token: current } } : {}) },
    });
    return { revoked: res.count };
  });

  /** Data export: everything we hold about the user, decrypted for them only. */
  app.get('/api/v1/me/export', async (req, reply) => {
    const user = await requireUser(deps, req);
    const [profile, memberships, privateInputs, consents, expenses, comments] = await Promise.all([
      db.travelerProfile.findUnique({ where: { userId: user.id } }),
      db.tripMember.findMany({
        where: { userId: user.id },
        include: { trip: { select: { id: true, title: true, status: true, createdAt: true } } },
      }),
      db.privateInput.findMany({ where: { userId: user.id } }),
      db.consent.findMany({ where: { userId: user.id } }),
      db.expenseEntry.findMany({ where: { createdBy: user.id } }),
      db.comment.findMany({ where: { authorId: user.id, deletedAt: null } }),
    ]);
    const dec = (v: string | null) => (v ? deps.cipher.decrypt(v) : null);
    reply.header('content-disposition', 'attachment; filename="roamtwice-export.json"');
    return {
      exportedAt: new Date().toISOString(),
      user,
      profile,
      memberships,
      privateInputs: privateInputs.map((p) => ({
        tripId: p.tripId,
        budgetMinor: dec(p.budgetCipher),
        currency: p.currency,
        origin: dec(p.originCipher),
        notes: dec(p.notesCipher),
        dietary: p.dietary,
        accessibility: p.accessibility,
      })),
      consents,
      expenses: expenses.map((e) => ({ ...e, amountMinor: Number(e.amountMinor) })),
      comments,
    };
  });

  /**
   * Account deletion: removes credentials, sessions, private inputs, consents and profile;
   * anonymises the user row; deletes trips where the user is the only member; other trips
   * keep shared, non-personal plan history with the author shown as "Deleted traveler".
   */
  app.delete('/api/v1/me', async (req) => {
    const user = await requireUser(deps, req);
    const { confirm } = (req.body ?? {}) as { confirm?: string };
    if (confirm !== 'DELETE')
      return {
        requiresConfirmation: true,
        message: 'Send {"confirm":"DELETE"} to delete your account.',
      };
    const result = await db.$transaction(async (tx) => {
      const owned = await tx.trip.findMany({
        where: { ownerId: user.id, deletedAt: null },
        select: {
          id: true,
          members: { where: { removedAt: null }, select: { userId: true, role: true } },
        },
      });
      let deletedTrips = 0;
      let transferred = 0;
      for (const t of owned) {
        const others = t.members.filter((m) => m.userId !== user.id);
        if (others.length === 0) {
          await tx.trip.update({ where: { id: t.id }, data: { deletedAt: new Date() } });
          deletedTrips++;
        } else {
          const heir = others.find((m) => m.role === 'organizer') ?? others[0]!;
          await tx.trip.update({ where: { id: t.id }, data: { ownerId: heir.userId } });
          await tx.tripMember.update({
            where: { tripId_userId: { tripId: t.id, userId: heir.userId } },
            data: { role: 'owner' },
          });
          transferred++;
        }
      }
      await tx.tripMember.updateMany({
        where: { userId: user.id },
        data: { removedAt: new Date() },
      });
      await tx.privateInput.deleteMany({ where: { userId: user.id } });
      await tx.consent.deleteMany({ where: { userId: user.id } });
      await tx.travelerProfile.deleteMany({ where: { userId: user.id } });
      await tx.locationGrant.deleteMany({ where: { userId: user.id } });
      await tx.session.deleteMany({ where: { userId: user.id } });
      await tx.account.deleteMany({ where: { userId: user.id } });
      await tx.user.update({
        where: { id: user.id },
        data: {
          deletedAt: new Date(),
          email: `deleted-${user.id}@deleted.invalid`,
          name: 'Deleted traveler',
          image: null,
        },
      });
      await tx.auditEvent.create({
        data: { actorId: user.id, action: 'account.delete', detail: { deletedTrips, transferred } },
      });
      return { deletedTrips, transferred };
    });
    return { deleted: true, ...result, note: 'Copies you downloaded earlier are not affected.' };
  });
}
