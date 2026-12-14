import type { FastifyInstance } from 'fastify';
import { errors, ExpenseCreateSchema } from '@roamtwice/contracts';
import type { Db, Prisma } from '@roamtwice/db';
import { balances, settlementPlan, type ExpenseEntry, type PlanDocument } from '@roamtwice/domain';
import type { z } from 'zod';
import { requireUser, type AppDeps } from '../context';
import { requireMember, type Membership } from '../lib/access';
import { parse } from '../lib/http';
import { emit } from '../services/outbox';
import { headOf } from '../services/revisions';

type ExpenseInput = z.infer<typeof ExpenseCreateSchema>;

export async function travelerIdsOf(db: Db, tripId: string): Promise<Set<string>> {
  const trip = await db.trip.findUniqueOrThrow({ where: { id: tripId } });
  const branchId =
    trip.finalBranchId ??
    trip.lastOpenedBranch ??
    (await db.branch.findFirstOrThrow({ where: { tripId, kind: 'main' } })).id;
  const { doc } = await headOf(db, tripId, branchId);
  return new Set((doc as PlanDocument).travelers.map((t) => t.id));
}

/** Insert an expense once per (trip, clientId). Replays return the original entry. */
export async function recordExpense(
  db: Db,
  tripId: string,
  m: Membership,
  e: ExpenseInput,
  travelers: Set<string>,
): Promise<{ id: string; duplicate: boolean }> {
  const ids = [e.payerId, ...e.split.map((s) => s.travelerId), ...(e.toId ? [e.toId] : [])];
  if (ids.some((id) => !travelers.has(id)))
    throw errors.badRequest('Expense references a traveler who is not on this trip');
  if (e.kind === 'settlement' && !e.toId) throw errors.badRequest('A settlement needs a recipient');
  if (e.kind !== 'settlement' && e.split.length === 0)
    throw errors.badRequest('Choose who the expense is for');
  const existing = await db.expenseEntry.findUnique({
    where: { tripId_clientId: { tripId, clientId: e.clientId } },
  });
  if (existing) return { id: existing.id, duplicate: true };
  try {
    const row = await db.$transaction(async (tx) => {
      const row = await tx.expenseEntry.create({
        data: {
          tripId,
          clientId: e.clientId,
          kind: e.kind,
          currency: e.currency,
          amountMinor: BigInt(e.amountMinor),
          payerId: e.payerId,
          split: e.split as Prisma.InputJsonValue,
          toId: e.toId,
          note: e.note,
          occurredAt: new Date(e.occurredAt),
          createdBy: m.userId,
        },
      });
      await emit(tx, tripId, 'expense.recorded', { expenseId: row.id });
      return row;
    });
    return { id: row.id, duplicate: false };
  } catch (err) {
    const again = await db.expenseEntry.findUnique({
      where: { tripId_clientId: { tripId, clientId: e.clientId } },
    });
    if (again) return { id: again.id, duplicate: true };
    throw err;
  }
}

export function moneyRoutes(app: FastifyInstance, deps: AppDeps, kick: () => void) {
  const { db } = deps;
  const T = '/api/v1/trips/:tripId';

  const load = async (tripId: string): Promise<ExpenseEntry[]> =>
    (await db.expenseEntry.findMany({ where: { tripId }, orderBy: { occurredAt: 'asc' } })).map(
      (r) => ({
        id: r.id,
        kind: r.kind as ExpenseEntry['kind'],
        currency: r.currency,
        amountMinor: Number(r.amountMinor),
        payerId: r.payerId,
        split: r.split as unknown as ExpenseEntry['split'],
        toId: r.toId ?? undefined,
        note: r.note ?? undefined,
        at: r.occurredAt.toISOString(),
      }),
    );

  app.get(`${T}/expenses`, async (req) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    await requireMember(db, tripId, user.id);
    const entries = await load(tripId);
    const b = balances(entries);
    return { items: entries, balances: b, settlement: settlementPlan(b) };
  });

  app.post(`${T}/expenses`, async (req, reply) => {
    const user = await requireUser(deps, req);
    const { tripId } = req.params as { tripId: string };
    const m = await requireMember(db, tripId, user.id, 'editor');
    const body = parse(ExpenseCreateSchema, req.body);
    const r = await recordExpense(db, tripId, m, body, await travelerIdsOf(db, tripId));
    kick();
    return reply.status(r.duplicate ? 200 : 201).send(r);
  });
}
