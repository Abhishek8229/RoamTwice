import { errors, HttpError } from '@roamtwice/contracts';
import type { Db, Prisma } from '@roamtwice/db';
import { hashOf } from '@roamtwice/domain';

/**
 * Idempotent writes. The first request with a key reserves it; repeats with the same payload
 * return the stored outcome; reuse with a different payload is rejected (422).
 */
export async function withIdempotency<T>(
  db: Db,
  userKey: string,
  key: string | undefined,
  route: string,
  body: unknown,
  fn: () => Promise<{ status: number; body: T }>,
): Promise<{ status: number; body: T; replayed: boolean }> {
  if (!key) {
    const r = await fn();
    return { ...r, replayed: false };
  }
  const requestHash = hashOf({ route, body });
  try {
    await db.idempotencyRecord.create({
      data: { userKey, key, route, requestHash, status: 0, response: {} },
    });
  } catch {
    const existing = await db.idempotencyRecord.findUnique({
      where: { userKey_key: { userKey, key } },
    });
    if (!existing) throw errors.conflict('Request could not be reserved; retry');
    if (existing.requestHash !== requestHash || existing.route !== route)
      throw errors.idempotencyMismatch();
    if (existing.status === 0)
      throw errors.conflict('An identical request is still in progress; retry shortly');
    return { status: existing.status, body: existing.response as T, replayed: true };
  }
  try {
    const r = await fn();
    await db.idempotencyRecord.update({
      where: { userKey_key: { userKey, key } },
      data: { status: r.status, response: r.body as Prisma.InputJsonValue },
    });
    return { ...r, replayed: false };
  } catch (err) {
    // Deterministic client errors are stored so a retry sees the same answer; others release the key.
    if (
      err instanceof HttpError &&
      err.status < 500 &&
      err.code !== 'stale_revision' &&
      err.code !== 'rate_limited'
    ) {
      const body = {
        error: { code: err.code, message: err.message, correlationId: 'replay', ...err.extra },
      };
      await db.idempotencyRecord.update({
        where: { userKey_key: { userKey, key } },
        data: { status: err.status, response: body as unknown as Prisma.InputJsonValue },
      });
    } else {
      await db.idempotencyRecord
        .delete({ where: { userKey_key: { userKey, key } } })
        .catch(() => undefined);
    }
    throw err;
  }
}
