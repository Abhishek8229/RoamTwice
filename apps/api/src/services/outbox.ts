import type { Prisma } from '@roamtwice/db';
import type { Db } from '@roamtwice/db';
import type { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import type { ServerEnvelope, ServerEventName } from '@roamtwice/contracts';

type Tx = Prisma.TransactionClient;

/**
 * Transactional outbox. Events are written in the same transaction as the state change and
 * published only after commit. Payloads are minimal (IDs, revision numbers) — clients refetch
 * authorised state, so no private data travels on the bus.
 */
export async function emit(
  tx: Tx,
  tripId: string,
  name: ServerEventName,
  payload: Record<string, unknown>,
  opts: { branchId?: string; revision?: number } = {},
): Promise<number> {
  const rows = await tx.$queryRaw<
    { seq: number }[]
  >`UPDATE trip SET seq = seq + 1 WHERE id = ${tripId}::uuid RETURNING seq`;
  const seq = rows[0]!.seq;
  await tx.outboxEvent.create({
    data: {
      tripId,
      seq,
      name,
      branchId: opts.branchId,
      revision: opts.revision,
      payload: payload as Prisma.InputJsonValue,
    },
  });
  return seq;
}

export function toEnvelope(row: {
  id: bigint;
  tripId: string;
  seq: number;
  name: string;
  branchId: string | null;
  revision: number | null;
  payload: unknown;
  createdAt: Date;
}): ServerEnvelope {
  return {
    v: 1,
    id: `evt-${row.tripId}-${row.seq}`,
    name: row.name as ServerEventName,
    tripId: row.tripId,
    branchId: row.branchId ?? undefined,
    revision: row.revision ?? undefined,
    seq: row.seq,
    at: row.createdAt.toISOString(),
    payload: row.payload,
  };
}

export function createDispatcher(
  db: Db,
  redis: Redis,
  log: { error: (o: object, m: string) => void },
) {
  let running = false;
  let again = false;
  let timer: NodeJS.Timeout | null = null;
  const instance = randomUUID();

  async function drain(): Promise<void> {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        const { count, failure } = await db.$transaction(async (tx) => {
          const rows = await tx.$queryRaw<
            {
              id: bigint;
              tripId: string;
              seq: number;
              name: string;
              branchId: string | null;
              revision: number | null;
              payload: unknown;
              createdAt: Date;
            }[]
          >`
            SELECT id, "tripId", seq, name, "branchId", revision, payload, "createdAt" FROM outbox_event
            WHERE "publishedAt" IS NULL ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED`;
          // Publish in order and stop at the first failure. Rows already on the bus are marked
          // published and committed, so a mid-batch Redis failure does not re-send them later.
          const sent: bigint[] = [];
          let failure: unknown = null;
          for (const r of rows) {
            try {
              await redis.publish(`trip:${r.tripId}`, JSON.stringify(toEnvelope(r)));
              sent.push(r.id);
            } catch (err) {
              failure = err;
              break;
            }
          }
          if (sent.length)
            await tx.$executeRaw`UPDATE outbox_event SET "publishedAt" = now() WHERE id = ANY(${sent}::bigint[])`;
          return { count: rows.length, failure };
        });
        if (failure) throw failure;
        if (count === 200) again = true;
      } while (again);
    } catch (err) {
      log.error({ err: (err as Error).message, instance }, 'outbox drain failed');
    } finally {
      running = false;
    }
  }

  return {
    kick: () => void drain(),
    start(intervalMs = 1000) {
      timer = setInterval(() => void drain(), intervalMs);
      timer.unref();
    },
    stop() {
      if (timer) clearInterval(timer);
    },
    drain,
  };
}
export type Dispatcher = ReturnType<typeof createDispatcher>;
