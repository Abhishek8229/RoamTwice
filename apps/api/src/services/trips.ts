import type { Db, Prisma } from '@roamtwice/db';
import {
  addDays,
  ENGINE_VERSION,
  hashOf,
  type PlanDocument,
  type Traveler,
} from '@roamtwice/domain';
import { SAMPLE_TRIPS } from '@roamtwice/fixtures';
import { errors } from '@roamtwice/contracts';
import { randomUUID } from 'node:crypto';
import type { SessionUser } from '../context';
import { emit } from './outbox';
import { validateDocument } from './revisions';

const COLORS = [
  '#ff6b4a',
  '#ffc145',
  '#4ad6a7',
  '#5aa9ff',
  '#c38bff',
  '#ff8fc7',
  '#9be15d',
  '#ffd166',
];

export function blankDocument(input: {
  title: string;
  startDate: string;
  days: number;
  zone: string;
  currency: string;
  ownerName: string;
}): PlanDocument {
  const travelerId = `t-${randomUUID().slice(0, 8)}`;
  return {
    schemaVersion: 1,
    id: `plan-${randomUUID().slice(0, 8)}`,
    title: input.title,
    currency: input.currency,
    zone: input.zone,
    sample: false,
    travelers: [
      {
        id: travelerId,
        name: input.ownerName.slice(0, 80) || 'Me',
        originPlaceId: 'origin-home',
        color: COLORS[0]!,
      },
    ],
    places: [
      {
        id: 'origin-home',
        name: 'Home area (private)',
        kind: 'home',
        lngLat: [77.209, 28.6139],
        zone: input.zone,
        private: true,
        ownerTravelerId: travelerId,
        provenance: { label: 'user_supplied', source: 'Default origin; edit in Trip Studio' },
      },
    ],
    days: Array.from({ length: input.days }, (_, i) => {
      const date = addDays(input.startDate, i);
      return {
        id: `day-${i + 1}`,
        date,
        label: new Date(`${date}T12:00:00Z`).toLocaleDateString('en-IN', {
          weekday: 'long',
          day: 'numeric',
          month: 'short',
          timeZone: 'UTC',
        }),
        startTime: '09:00',
      };
    }),
    events: [],
    charges: [],
    levers: [],
    routes: [],
  };
}

/** Copy a sample into a real, private plan: drops the sample label and makes the owner the first traveler. */
export function documentFromSample(sampleId: string, ownerName: string): PlanDocument {
  const s = SAMPLE_TRIPS[sampleId];
  if (!s) throw errors.notFound('Unknown sample');
  const doc = structuredClone(s.plan) as PlanDocument & { travelers: { name: string }[] };
  return {
    ...doc,
    id: `plan-${randomUUID().slice(0, 8)}`,
    title: doc.title.replace(' (sample)', ''),
    sample: false,
    travelers: doc.travelers.map((t, i) =>
      i === 0 ? { ...t, name: ownerName.slice(0, 80) || t.name } : t,
    ),
  };
}

/** Profile preferences become explicit traveler constraints (F08). Editing them inside a trip is a trip-only override. */
export function travelerPrefs(p: unknown): Partial<Traveler> {
  if (!p || typeof p !== 'object') return {};
  const prefs = p as {
    maxWalkMinPerDay?: unknown;
    maxContinuousSittingMin?: unknown;
    restMinPerDay?: unknown;
    avoidOvernight?: unknown;
  };
  const num = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
  const walk = num(prefs.maxWalkMinPerDay);
  const sit = num(prefs.maxContinuousSittingMin);
  const rest = num(prefs.restMinPerDay);
  const modes = Array.isArray(prefs.avoidOvernight)
    ? prefs.avoidOvernight.filter((m): m is 'bus' | 'car' | 'train' | 'flight' =>
        ['bus', 'car', 'train', 'flight'].includes(m as string),
      )
    : [];
  return {
    ...(walk ? { maxWalkMinPerDay: walk } : {}),
    ...(sit ? { maxContinuousSittingMin: sit } : {}),
    ...(rest ? { restMinPerDay: rest } : {}),
    ...(modes.length ? { avoidOvernight: modes } : {}),
  };
}

/** Load the user's saved profile preferences as traveler constraints. */
export async function profileConstraints(db: Db, userId: string): Promise<Partial<Traveler>> {
  const profile = await db.travelerProfile.findUnique({ where: { userId } });
  return travelerPrefs(profile?.preferences);
}

/**
 * Apply profile constraints to the owner's traveler. With `override` (blank and sample trips, where the
 * owner takes over traveler 0) the profile wins; otherwise values already in the plan are kept.
 */
export function withOwnerPrefs(
  doc: PlanDocument,
  prefs: Partial<Traveler>,
  opts: { override?: boolean; ownerIndex?: number } = {},
): PlanDocument {
  if (!Object.keys(prefs).length) return doc;
  const idx = opts.ownerIndex ?? 0;
  return {
    ...doc,
    travelers: doc.travelers.map((t, i) =>
      i === idx ? (opts.override ? { ...t, ...prefs } : { ...prefs, ...t }) : t,
    ),
  };
}

export interface CreatedTrip {
  readonly tripId: string;
  readonly branchId: string;
  readonly revisionId: string;
}

export async function createTrip(
  db: Db,
  user: SessionUser,
  docInput: PlanDocument,
  opts: { forkedFromPubId?: string; ownerTravelerId?: string } = {},
): Promise<CreatedTrip> {
  const doc = validateDocument(docInput);
  const travelerId = opts.ownerTravelerId ?? doc.travelers[0]!.id;
  return db.$transaction(async (tx) => {
    const trip = await tx.trip.create({
      data: {
        ownerId: user.id,
        title: doc.title,
        status: 'planning',
        sample: doc.sample,
        currency: doc.currency,
        zone: doc.zone,
        startsOn: doc.days[0]?.date,
        endsOn: doc.days[doc.days.length - 1]?.date,
        forkedFromPubId: opts.forkedFromPubId,
      },
    });
    await tx.tripMember.create({
      data: { tripId: trip.id, userId: user.id, role: 'owner', travelerId, attendance: 'going' },
    });
    const branch = await tx.branch.create({
      data: { tripId: trip.id, name: 'Main plan', kind: 'main', createdById: user.id },
    });
    const rev = await tx.revision.create({
      data: {
        tripId: trip.id,
        branchId: branch.id,
        number: 1,
        parentIds: [],
        authorId: user.id,
        document: doc as unknown as Prisma.InputJsonValue,
        changeSet: [{ type: 'document.create' }] as unknown as Prisma.InputJsonValue,
        message: opts.forkedFromPubId ? 'Forked from a public plan' : 'Trip created',
        engineVersion: ENGINE_VERSION,
        docHash: hashOf(doc),
      },
    });
    await tx.branch.update({ where: { id: branch.id }, data: { headRevisionId: rev.id } });
    await tx.trip.update({ where: { id: trip.id }, data: { lastOpenedBranch: branch.id } });
    await tx.auditEvent.create({
      data: { actorId: user.id, tripId: trip.id, action: 'trip.create', target: trip.id },
    });
    await emit(
      tx,
      trip.id,
      'revision.committed',
      { branchId: branch.id, revision: 1, revisionId: rev.id },
      { branchId: branch.id, revision: 1 },
    );
    return { tripId: trip.id, branchId: branch.id, revisionId: rev.id };
  });
}
