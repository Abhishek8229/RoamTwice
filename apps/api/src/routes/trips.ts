import type { FastifyInstance } from 'fastify';
import {
  ClaimDraftSchema,
  CreateTripSchema,
  errors,
  GuestDraftSchema,
  InviteAcceptSchema,
  InviteCreateSchema,
  MemberPatchSchema,
  PrivateInputSchema,
  TripPatchSchema,
} from '@roamtwice/contracts';
import type { Prisma } from '@roamtwice/db';
import type { PlanDocument } from '@roamtwice/domain';
import { randomUUID } from 'node:crypto';
import { fromNodeHeaders } from 'better-auth/node';
import {
  idempotencyKey,
  currentUser,
  requireOwnerAccount,
  requireUser,
  type AppDeps,
  accountLimit,
} from '../context';
import { atLeast, requireMember } from '../lib/access';
import { randomToken, sha256 } from '../lib/crypto';
import { parse } from '../lib/http';
import {
  blankDocument,
  createTrip,
  documentFromSample,
  profileConstraints,
  withOwnerPrefs,
} from '../services/trips';
import { withIdempotency } from '../services/idempotency';
import { commitRevision, headOf, validateDocument } from '../services/revisions';
import { emit } from '../services/outbox';

export function tripRoutes(app: FastifyInstance, deps: AppDeps, kick: () => void) {
  const { db } = deps;

  app.post('/api/v1/trips', async (req, reply) => {
    const user = await requireOwnerAccount(deps, req);
    const body = parse(CreateTripSchema, req.body);
    const out = await withIdempotency(
      db,
      user.id,
      idempotencyKey(req),
      'POST /trips',
      body,
      async () => {
        let doc: PlanDocument;
        const prefs = await profileConstraints(db, user.id);
        if (body.source === 'sample')
          doc = withOwnerPrefs(documentFromSample(body.sampleId, user.name), prefs, {
            override: true,
          });
        else if (body.source === 'blank')
          doc = withOwnerPrefs(blankDocument({ ...body, ownerName: user.name }), prefs, {
            override: true,
          });
        else doc = withOwnerPrefs({ ...validateDocument(body.document), sample: false }, prefs);
        const created = await createTrip(db, user, doc);
        return { status: 201, body: created };
      },
    );
    kick();
    return reply.status(out.status).send(out.body);
  });

  app.get('/api/v1/trips', async (req) => {
    const user = await requireUser(deps, req);
    const q = req.query as { status?: string; cursor?: string; limit?: string };
    const take = Math.min(Number(q.limit ?? 50) || 50, 100);
    const rows = await db.tripMember.findMany({
      where: { userId: user.id, removedAt: null, trip: { deletedAt: null } },
      include: {
        trip: { include: { _count: { select: { members: { where: { removedAt: null } } } } } },
      },
      orderBy: { trip: { updatedAt: 'desc' } },
      take: take + 1,
      ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
    });
    const items = rows.slice(0, take).map((m) => ({
      id: m.trip.id,
      title: m.trip.title,
      status: m.trip.archivedAt ? 'archived' : m.trip.status,
      role: m.role,
      startsOn: m.trip.startsOn,
      endsOn: m.trip.endsOn,
      members: m.trip._count.members,
      lastBranchId: m.trip.lastOpenedBranch,
      updatedAt: m.trip.updatedAt.toISOString(),
      invited: m.attendance === 'pending' && m.role !== 'owner',
    }));
    return { items, nextCursor: rows.length > take ? rows[take - 1]!.id : null };
  });

  app.get('/api/v1/trips/:tripId', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    const m = await requireMember(db, tripId, user.id);
    const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
    const [members, branches, invites] = await Promise.all([
      db.tripMember.findMany({
        where: { tripId, removedAt: null },
        include: { user: { select: { name: true } } },
        orderBy: { joinedAt: 'asc' },
      }),
      db.branch.findMany({ where: { tripId, archivedAt: null }, orderBy: { createdAt: 'asc' } }),
      atLeast(m.role, 'organizer')
        ? db.invite.findMany({
            where: { tripId, revokedAt: null, expiresAt: { gt: new Date() } },
            orderBy: { createdAt: 'desc' },
          })
        : Promise.resolve([]),
    ]);
    const heads = await db.revision.findMany({
      where: { id: { in: branches.map((b) => b.headRevisionId!).filter(Boolean) } },
      select: { id: true, number: true, createdAt: true },
    });
    const responded = await db.privateInput.findMany({
      where: { tripId },
      select: { userId: true },
    });
    return {
      trip: {
        id: trip.id,
        title: trip.title,
        status: trip.archivedAt ? 'archived' : trip.status,
        currency: trip.currency,
        zone: trip.zone,
        decisionRule: trip.decisionRule,
        finalApproverMemberId: members.find((x) => x.userId === trip.finalApproverId)?.id ?? null,
        finalBranchId: trip.finalBranchId,
        finalRevisionId: trip.finalRevisionId,
        lastBranchId: trip.lastOpenedBranch,
        seq: trip.seq,
        forkedFromPubId: trip.forkedFromPubId,
      },
      me: { role: m.role, travelerId: m.travelerId, memberId: m.memberId },
      members: members.map((x) => ({
        id: x.id,
        name: x.user.name,
        role: x.role,
        travelerId: x.travelerId,
        attendance: x.attendance,
        responded: responded.some((r) => r.userId === x.userId),
        isMe: x.userId === user.id,
      })),
      branches: branches.map((b) => ({
        id: b.id,
        name: b.name,
        kind: b.kind,
        headRevisionId: b.headRevisionId,
        headRevision: heads.find((h) => h.id === b.headRevisionId)?.number ?? null,
        forkRevisionId: b.forkRevisionId,
      })),
      invites: invites.map((i) => ({
        id: i.id,
        role: i.role,
        uses: i.uses,
        maxUses: i.maxUses,
        expiresAt: i.expiresAt.toISOString(),
      })),
    };
  });

  app.patch('/api/v1/trips/:tripId', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    const me = await requireMember(db, tripId, user.id, 'organizer');
    const body = parse(TripPatchSchema, req.body);
    // F04: decision rules and the final approver are the owner's to define.
    if (
      (body.decisionRule !== undefined || body.finalApproverMemberId !== undefined) &&
      me.role !== 'owner'
    )
      throw errors.forbidden('Only the trip owner can change the decision rule or final approver');
    let finalApproverId: string | null | undefined;
    if (body.finalApproverMemberId !== undefined) {
      if (body.finalApproverMemberId === null) finalApproverId = null;
      else {
        const target = await db.tripMember.findFirst({
          where: { id: body.finalApproverMemberId, tripId, removedAt: null },
        });
        if (!target || !atLeast(target.role, 'organizer'))
          throw errors.badRequest('The final approver must be the owner or an organizer');
        finalApproverId = target.userId;
      }
    }
    const trip = await db.trip.update({
      where: { id: tripId },
      data: {
        title: body.title,
        decisionRule: body.decisionRule,
        finalApproverId,
        ...(body.archived === undefined ? {} : { archivedAt: body.archived ? new Date() : null }),
      },
    });
    return { trip: { id: trip.id, title: trip.title, archived: !!trip.archivedAt } };
  });

  app.delete('/api/v1/trips/:tripId', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id, 'owner');
    const { confirmTitle } = (req.body ?? {}) as { confirmTitle?: string };
    const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
    if (confirmTitle !== trip.title)
      throw errors.badRequest('Type the trip title to confirm deletion');
    await db.$transaction([
      db.trip.update({ where: { id: tripId }, data: { deletedAt: new Date() } }),
      db.privateInput.deleteMany({ where: { tripId } }),
      db.locationGrant.deleteMany({ where: { tripId } }),
      db.publication.updateMany({ where: { tripId }, data: { status: 'removed' } }),
      db.auditEvent.create({ data: { actorId: user.id, tripId, action: 'trip.delete' } }),
    ]);
    return { deleted: true };
  });

  app.post('/api/v1/trips/:tripId/duplicate', async (req, reply) => {
    const user = await requireOwnerAccount(deps, req);
    const { tripId } = req.params as { tripId: string };
    const m = await requireMember(db, tripId, user.id);
    const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
    const { doc } = await headOf(
      db,
      tripId,
      trip.lastOpenedBranch ?? (await db.branch.findFirstOrThrow({ where: { tripId } })).id,
    );
    const created = await createTrip(
      db,
      user,
      { ...doc, title: `${doc.title} (copy)` },
      { ownerTravelerId: m.travelerId },
    );
    kick();
    return reply.status(201).send(created);
  });

  // ───────── Guest drafts: preserve a sandbox through sign-in, claimable once.
  app.post(
    '/api/v1/guest-drafts',
    { config: { rateLimit: accountLimit(deps, 20, '1 hour') } },
    async (req, reply) => {
      const body = parse(GuestDraftSchema, req.body);
      const doc = validateDocument(body.document);
      const claimToken = randomToken(24);
      const draft = await db.guestDraft.create({
        data: {
          tokenHash: sha256(claimToken),
          document: doc as unknown as Prisma.InputJsonValue,
          sandbox: body.sandbox as Prisma.InputJsonValue,
          expiresAt: new Date(Date.now() + 7 * 864e5),
        },
      });
      return reply
        .status(201)
        .send({ draftId: draft.id, claimToken, expiresAt: draft.expiresAt.toISOString() });
    },
  );

  app.post('/api/v1/guest-drafts/:draftId/claim', async (req, reply) => {
    const user = await requireOwnerAccount(deps, req);
    const { draftId } = req.params as { draftId: string };
    const { claimToken } = parse(ClaimDraftSchema, req.body);
    if (!/^[0-9a-f-]{36}$/i.test(draftId)) throw errors.notFound();
    const created = await db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        {
          id: string;
          tokenHash: string;
          claimedAt: Date | null;
          expiresAt: Date;
          tripId: string | null;
          claimedBy: string | null;
        }[]
      >`
        SELECT id, "tokenHash", "claimedAt", "expiresAt", "tripId", "claimedBy" FROM guest_draft WHERE id = ${draftId}::uuid FOR UPDATE`;
      const d = rows[0];
      if (!d || d.tokenHash !== sha256(claimToken)) throw errors.notFound('Draft not found');
      if (d.claimedAt) {
        if (d.claimedBy === user.id && d.tripId) return { tripId: d.tripId, alreadyClaimed: true };
        throw errors.gone('This draft was already claimed');
      }
      if (d.expiresAt < new Date()) throw errors.gone('This draft has expired');
      await tx.guestDraft.update({
        where: { id: draftId },
        data: { claimedAt: new Date(), claimedBy: user.id },
      });
      return { tripId: null as string | null, alreadyClaimed: false };
    });
    if (created.tripId) return { tripId: created.tripId, alreadyClaimed: true };
    const draft = await db.guestDraft.findUniqueOrThrow({ where: { id: draftId } });
    const doc = draft.document as unknown as PlanDocument;
    const trip = await createTrip(db, user, {
      ...doc,
      sample: false,
      title: doc.title.replace(' (sample)', ''),
      travelers: doc.travelers.map((t, i) => (i === 0 ? { ...t, name: user.name } : t)),
    });
    await db.guestDraft.update({
      where: { id: draftId },
      data: { tripId: trip.tripId, document: {} },
    });
    kick();
    return reply.status(201).send({ ...trip, sandbox: draft.sandbox, alreadyClaimed: false });
  });

  // ───────── Invitations (revocable, expiring, bounded use; only token hashes stored)
  app.post(
    '/api/v1/trips/:tripId/invites',
    { config: { rateLimit: accountLimit(deps, 30, '1 hour') } },
    async (req, reply) => {
      const user = await requireOwnerAccount(deps, req);
      const { tripId } = req.params as { tripId: string };
      await requireMember(db, tripId, user.id, 'organizer');
      const body = parse(InviteCreateSchema, req.body ?? {});
      const token = randomToken(24);
      const invite = await db.invite.create({
        data: {
          tripId,
          tokenHash: sha256(token),
          role: body.role,
          maxUses: body.maxUses,
          expiresAt: new Date(Date.now() + body.expiresInHours * 3600e3),
          createdById: user.id,
        },
      });
      await db.auditEvent.create({
        data: {
          actorId: user.id,
          tripId,
          action: 'invite.create',
          target: invite.id,
          detail: { role: body.role },
        },
      });
      return reply.status(201).send({
        id: invite.id,
        token,
        url: `${deps.env.NEXT_PUBLIC_APP_URL}/invite/${token}`,
        expiresAt: invite.expiresAt.toISOString(),
        role: invite.role,
      });
    },
  );

  app.delete('/api/v1/trips/:tripId/invites/:inviteId', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId, inviteId } = req.params as { tripId: string; inviteId: string };
    await requireMember(db, tripId, user.id, 'organizer');
    await db.invite.updateMany({
      where: { id: inviteId, tripId },
      data: { revokedAt: new Date() },
    });
    return { revoked: true };
  });

  app.get('/api/v1/invites/:token', async (req) => {
    const { token } = req.params as { token: string };
    const invite = await db.invite.findUnique({
      where: { tokenHash: sha256(token) },
      include: { trip: { select: { title: true, deletedAt: true } } },
    });
    if (!invite || invite.trip.deletedAt) throw errors.notFound('Invitation not found');
    if (invite.revokedAt || invite.expiresAt < new Date() || invite.uses >= invite.maxUses)
      throw errors.gone('This invitation has expired or was revoked');
    return {
      tripTitle: invite.trip.title,
      role: invite.role,
      expiresAt: invite.expiresAt.toISOString(),
    };
  });

  app.post(
    '/api/v1/invites/accept',
    { config: { rateLimit: accountLimit(deps, 20, '10 minutes') } },
    async (req, reply) => {
      const body = parse(InviteAcceptSchema, req.body);
      const tokenHash = sha256(body.token);
      const existingUser = await currentUser(deps, req);
      let guest: { id: string; name: string; cookies: string[] } | undefined;
      if (!existingUser) {
        if (req.headers.origin !== deps.env.NEXT_PUBLIC_APP_URL)
          throw errors.forbidden('Invitation must be accepted from RoamTwice');
        const name = body.name?.trim();
        if (!name) throw errors.badRequest('Enter a display name to join as a guest');
        const invite = await db.invite.findUnique({
          where: { tokenHash },
          include: { trip: { select: { deletedAt: true } } },
        });
        if (!invite || invite.trip.deletedAt) throw errors.notFound('Invitation not found');
        if (invite.revokedAt || invite.expiresAt <= new Date() || invite.uses >= invite.maxUses)
          throw errors.gone('This invitation has expired or was revoked');
        // Guests are issued a session internally, and do not receive a cookie unless the
        // invite is still valid under lock when the membership is written.
        const headers = fromNodeHeaders(req.headers);
        headers.set('x-forwarded-for', req.ip);
        const authResponse = await deps.auth.api.signInAnonymous({ headers, asResponse: true });
        if (!authResponse.ok) throw errors.unauthenticated();
        const data = (await authResponse.json()) as { user: { id: string } };
        guest = { id: data.user.id, name, cookies: authResponse.headers.getSetCookie() };
        if (!guest.cookies.length) {
          await db.user.deleteMany({ where: { id: guest.id, isAnonymous: true } });
          throw new Error('No session cookie was issued to the invited guest');
        }
      }
      const user = existingUser ?? guest!;
      const result = await db
        .$transaction(async (tx) => {
          const rows = await tx.$queryRaw<
            {
              id: string;
              tripId: string;
              role: string;
              uses: number;
              maxUses: number;
              expiresAt: Date;
              revokedAt: Date | null;
            }[]
          >`
        SELECT i.id, i."tripId", i.role::text, i.uses, i."maxUses", i."expiresAt", i."revokedAt"
        FROM invite i JOIN trip t ON t.id = i."tripId"
        WHERE i."tokenHash" = ${tokenHash} AND t."deletedAt" IS NULL FOR UPDATE OF i`;
          const inv = rows[0];
          if (!inv) throw errors.notFound('Invitation not found');
          const existing = await tx.tripMember.findUnique({
            where: { tripId_userId: { tripId: inv.tripId, userId: user.id } },
          });
          if (existing && !existing.removedAt)
            return { tripId: inv.tripId, joined: false, travelerId: existing.travelerId };
          if (inv.revokedAt || inv.expiresAt <= new Date() || inv.uses >= inv.maxUses)
            throw errors.gone('This invitation has expired or was revoked');
          if (guest) await tx.user.update({ where: { id: guest.id }, data: { name: guest.name } });
          await tx.invite.update({ where: { id: inv.id }, data: { uses: { increment: 1 } } });
          const travelerId = existing?.travelerId ?? `t-${randomUUID().slice(0, 8)}`;
          if (existing)
            await tx.tripMember.update({
              where: { id: existing.id },
              data: { removedAt: null, role: inv.role as 'editor', attendance: 'pending' },
            });
          else
            await tx.tripMember.create({
              data: { tripId: inv.tripId, userId: user.id, role: inv.role as 'editor', travelerId },
            });
          await tx.auditEvent.create({
            data: { actorId: user.id, tripId: inv.tripId, action: 'invite.accept', target: inv.id },
          });
          return { tripId: inv.tripId, joined: true, travelerId };
        })
        .catch(async (error: unknown) => {
          // A concurrent request may use or revoke the invite before the transaction starts.
          if (guest) await db.user.deleteMany({ where: { id: guest.id, isAnonymous: true } });
          throw error;
        });
      if (guest) reply.header('set-cookie', guest.cookies);
      if (result.joined) {
        // Add the new member as a traveler in the main plan (a normal, attributable revision).
        const trip = await db.trip.findUniqueOrThrow({ where: { id: result.tripId } });
        const branchId =
          trip.lastOpenedBranch ??
          (await db.branch.findFirstOrThrow({ where: { tripId: trip.id, kind: 'main' } })).id;
        const { head, doc } = await headOf(db, trip.id, branchId);
        if (!doc.travelers.some((t) => t.id === result.travelerId)) {
          const colors = [
            '#ff6b4a',
            '#ffc145',
            '#4ad6a7',
            '#5aa9ff',
            '#c38bff',
            '#ff8fc7',
            '#9be15d',
            '#ffd166',
          ];
          await commitRevision(db, {
            tripId: trip.id,
            branchId,
            baseRevision: head.number,
            authorId: user.id,
            message: `${user.name} joined`,
            // The new traveler gets their own private starting point, never someone else's home.
            commands: [
              {
                type: 'place.add',
                place: {
                  id: `origin-${result.travelerId}`,
                  name: 'Starting point (private)',
                  kind: 'home',
                  lngLat: (doc.places.find((p) => !p.private) ?? doc.places[0])?.lngLat ?? [
                    77.21, 28.61,
                  ],
                  zone: doc.zone,
                  private: true,
                  ownerTravelerId: result.travelerId,
                  provenance: {
                    label: 'unknown',
                    source: 'Set your own origin in your private details',
                  },
                },
              },
              {
                type: 'traveler.add',
                traveler: {
                  ...(await profileConstraints(db, user.id)),
                  id: result.travelerId,
                  name: body.name ?? user.name,
                  originPlaceId: `origin-${result.travelerId}`,
                  color: colors[doc.travelers.length % colors.length]!,
                },
              },
            ],
          }).catch(() => undefined);
        }
        kick();
      }
      return result;
    },
  );

  // ───────── Members
  app.patch('/api/v1/trips/:tripId/members/:memberId', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId, memberId } = req.params as { tripId: string; memberId: string };
    const me = await requireMember(db, tripId, user.id);
    const body = parse(MemberPatchSchema, req.body);
    const target = await db.tripMember.findFirst({
      where: { id: memberId, tripId, removedAt: null },
    });
    if (!target) throw errors.notFound('Member not found');
    if (body.role && (!atLeast(me.role, 'organizer') || target.role === 'owner'))
      throw errors.forbidden(
        'Only organisers can change roles, and the owner role cannot be changed here',
      );
    if (body.attendance && target.userId !== user.id)
      throw errors.forbidden('You can only set your own attendance');
    if (body.role && me.role !== 'owner') {
      const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
      if (trip.finalApproverId === target.userId)
        throw errors.forbidden('Only the owner can change the final approver’s role');
    }
    const updated = await db.$transaction(async (tx) => {
      const u = await tx.tripMember.update({ where: { id: memberId }, data: body });
      if (body.role)
        await emit(tx, tripId, 'access.revoked', {
          userId: target.userId,
          reason: 'role_changed',
          role: body.role,
        });
      return u;
    });
    kick();
    return { member: { id: updated.id, role: updated.role, attendance: updated.attendance } };
  });

  app.delete('/api/v1/trips/:tripId/members/:memberId', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId, memberId } = req.params as { tripId: string; memberId: string };
    const me = await requireMember(db, tripId, user.id);
    const target = await db.tripMember.findFirst({
      where: { id: memberId, tripId, removedAt: null },
    });
    if (!target) throw errors.notFound('Member not found');
    const leaving = target.userId === user.id;
    if (!leaving && !atLeast(me.role, 'organizer'))
      throw errors.forbidden('Only organisers can remove members');
    if (target.role === 'owner')
      throw errors.conflict('Transfer ownership before the owner leaves');
    if (!leaving && me.role !== 'owner') {
      const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
      if (trip.finalApproverId === target.userId)
        throw errors.forbidden('Only the owner can remove the final approver');
    }
    await db.$transaction(async (tx) => {
      await tx.tripMember.update({ where: { id: memberId }, data: { removedAt: new Date() } });
      await tx.privateInput.deleteMany({ where: { tripId, userId: target.userId } });
      await tx.locationGrant.updateMany({
        where: { tripId, userId: target.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await emit(tx, tripId, 'access.revoked', {
        userId: target.userId,
        reason: leaving ? 'left' : 'removed',
      });
      await tx.auditEvent.create({
        data: {
          actorId: user.id,
          tripId,
          action: leaving ? 'member.leave' : 'member.remove',
          target: memberId,
        },
      });
    });
    deps.hub.revokeUser(tripId, target.userId);
    kick();
    return { removed: true };
  });

  app.post('/api/v1/trips/:tripId/transfer-ownership', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id, 'owner');
    const { memberId } = (req.body ?? {}) as { memberId?: string };
    const target = await db.tripMember.findFirst({
      where: { id: memberId, tripId, removedAt: null },
    });
    if (!target) throw errors.notFound('Member not found');
    await db.$transaction([
      db.tripMember.update({ where: { id: target.id }, data: { role: 'owner' } }),
      db.tripMember.update({
        where: { tripId_userId: { tripId, userId: user.id } },
        data: { role: 'organizer' },
      }),
      db.trip.update({ where: { id: tripId }, data: { ownerId: target.userId } }),
    ]);
    return { transferred: true };
  });

  // ───────── Private inputs (never returned to anyone but their owner)
  app.get('/api/v1/trips/:tripId/me/private', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const p = await db.privateInput.findUnique({
      where: { tripId_userId: { tripId, userId: user.id } },
    });
    if (!p) return { private: null };
    const dec = (v: string | null) => (v ? deps.cipher.decrypt(v) : null);
    return {
      private: {
        budgetMinor: p.budgetCipher ? Number(dec(p.budgetCipher)) : null,
        currency: p.currency,
        origin: dec(p.originCipher),
        notes: dec(p.notesCipher),
        dietary: p.dietary,
        shareDietary: p.shareDietary,
        accessibility: p.accessibility,
        shareAccessible: p.shareAccessible,
      },
    };
  });

  app.put('/api/v1/trips/:tripId/me/private', async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    const m = await requireMember(db, tripId, user.id);
    const b = parse(PrivateInputSchema, req.body);
    const enc = (v: string | null | undefined) =>
      v === undefined ? undefined : v === null ? null : deps.cipher.encrypt(v);
    const data = {
      budgetCipher:
        b.budgetMinor === undefined
          ? undefined
          : b.budgetMinor === null
            ? null
            : deps.cipher.encrypt(String(b.budgetMinor)),
      currency: b.currency,
      originCipher: enc(b.origin),
      notesCipher: enc(b.notes),
      dietary: b.dietary,
      shareDietary: b.shareDietary,
      accessibility: b.accessibility,
      shareAccessible: b.shareAccessible,
    };
    await db.privateInput.upsert({
      where: { tripId_userId: { tripId, userId: user.id } },
      create: { tripId, userId: user.id, travelerId: m.travelerId, ...data },
      update: data,
    });
    // Only a "responded" signal is broadcast — never the values.
    await db.$transaction(async (tx) =>
      emit(tx, tripId, 'presence', { kind: 'responded', memberId: m.memberId }),
    );
    kick();
    return { saved: true };
  });
}
