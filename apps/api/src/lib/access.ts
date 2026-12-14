import { errors } from '@roamtwice/contracts';
import type { Db } from '@roamtwice/db';

export type Role = 'owner' | 'organizer' | 'editor' | 'viewer';
const RANK: Record<Role, number> = { owner: 4, organizer: 3, editor: 2, viewer: 1 };

export interface Membership {
  readonly memberId: string;
  readonly tripId: string;
  readonly userId: string;
  readonly role: Role;
  readonly travelerId: string;
}

export function atLeast(role: Role, min: Role): boolean {
  return RANK[role] >= RANK[min];
}

/**
 * Object-level authorisation for every trip-scoped operation (HTTP, socket, job, export).
 * Non-members get 404 so trip IDs cannot be probed.
 */
export async function requireMember(
  db: Db,
  tripId: string,
  userId: string,
  min: Role = 'viewer',
): Promise<Membership> {
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) throw errors.notFound('Trip not found');
  const m = await db.tripMember.findFirst({
    where: { tripId, userId, removedAt: null, trip: { deletedAt: null } },
    select: { id: true, tripId: true, userId: true, role: true, travelerId: true },
  });
  if (!m) throw errors.notFound('Trip not found');
  if (!atLeast(m.role as Role, min))
    throw errors.forbidden(`This action needs the ${min} role or higher`);
  return {
    memberId: m.id,
    tripId: m.tripId,
    userId: m.userId,
    role: m.role as Role,
    travelerId: m.travelerId,
  };
}

export async function findMember(
  db: Db,
  tripId: string,
  userId: string,
): Promise<Membership | null> {
  try {
    return await requireMember(db, tripId, userId);
  } catch {
    return null;
  }
}
