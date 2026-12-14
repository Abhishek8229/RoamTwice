import { major, type Money, type PlanDocument, type PrivateInputs } from '@roamtwice/domain';
import type { Db } from '@roamtwice/db';
import type { Cipher } from '../lib/crypto';

/**
 * Privacy boundary. Shared documents never contain private inputs; this module adds the
 * view-specific redaction (private places) and loads private inputs only for authorised
 * server-side computation.
 */
export function sanitizeDocFor(doc: PlanDocument, viewerTravelerId: string | null): PlanDocument {
  const ownPlaces = new Set(
    doc.travelers.filter((t) => t.id === viewerTravelerId).map((t) => t.originPlaceId),
  );
  return {
    ...doc,
    places: doc.places.map((p) =>
      p.private && !ownPlaces.has(p.id)
        ? {
            ...p,
            name: 'Home area (private)',
            lngLat: [Math.round(p.lngLat[0] * 10) / 10, Math.round(p.lngLat[1] * 10) / 10] as const,
          }
        : p,
    ),
  };
}

/** Public snapshots: drop private places entirely, strip booking references and notes, anonymise travelers. */
export function sanitizeForPublic(doc: PlanDocument): PlanDocument {
  const privatePlaces = new Set(
    doc.places.filter((p) => p.private || p.kind === 'home').map((p) => p.id),
  );
  const travelerIds = doc.travelers.map((t) => t.id);
  const alias = new Map(travelerIds.map((id, i) => [id, `traveler-${i + 1}`]));
  const a = (id: string) => alias.get(id) ?? id;
  return {
    ...doc,
    id: 'public',
    travelers: doc.travelers.map((t, i) => ({
      id: a(t.id),
      name: `Traveler ${i + 1}`,
      originPlaceId: privatePlaces.has(t.originPlaceId) ? 'origin-hidden' : t.originPlaceId,
      color: t.color,
    })),
    places: [
      ...doc.places.filter((p) => !privatePlaces.has(p.id)),
      ...(privatePlaces.size
        ? [
            {
              id: 'origin-hidden',
              name: 'Origin (hidden)',
              kind: 'city' as const,
              lngLat: [0, 0] as const,
              zone: doc.zone,
              provenance: { label: 'unknown' as const, source: 'Hidden for privacy' },
            },
          ]
        : []),
    ],
    events: doc.events.map((e) => {
      const { bookingId: _b, note: _n, ...rest } = e;
      return {
        ...rest,
        attendees: e.attendees.map(a),
        fromPlaceId:
          e.fromPlaceId && privatePlaces.has(e.fromPlaceId) ? 'origin-hidden' : e.fromPlaceId,
        toPlaceId: e.toPlaceId && privatePlaces.has(e.toPlaceId) ? 'origin-hidden' : e.toPlaceId,
      };
    }),
    charges: doc.charges.map((c) => ({
      ...c,
      beneficiaries: c.beneficiaries.map(a),
      status: c.status === 'booked' || c.status === 'paid' ? 'quote' : c.status,
    })),
    routes: doc.routes.filter(
      (r) =>
        !doc.events.some(
          (e) =>
            e.routeId === r.id &&
            ((e.fromPlaceId && privatePlaces.has(e.fromPlaceId)) ||
              (e.toPlaceId && privatePlaces.has(e.toPlaceId))),
        ),
    ),
  };
}

export async function loadPrivateInputs(
  db: Db,
  cipher: Cipher,
  tripId: string,
): Promise<PrivateInputs> {
  const rows = await db.privateInput.findMany({
    where: { tripId },
    select: { travelerId: true, budgetCipher: true, currency: true },
  });
  const budgets: Record<string, Money> = {};
  for (const r of rows) {
    if (!r.budgetCipher) continue;
    const minor = Number(cipher.decrypt(r.budgetCipher));
    if (Number.isSafeInteger(minor))
      budgets[r.travelerId] = { amountMinor: minor, currency: r.currency };
  }
  return { budgets };
}

export function sampleBudgets(doc: PlanDocument, rupees: number): PrivateInputs {
  return {
    budgets: Object.fromEntries(doc.travelers.map((t) => [t.id, major(rupees, doc.currency)])),
  };
}
