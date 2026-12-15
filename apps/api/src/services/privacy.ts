import { major, type Money, type PlanDocument, type PrivateInputs } from '@roamtwice/domain';
import type { Db } from '@roamtwice/db';
import type { Cipher } from '../lib/crypto';

/**
 * Privacy boundary. Shared documents never contain private inputs; this module adds the
 * view-specific redaction (private places) and loads private inputs only for authorised
 * server-side computation.
 */
/**
 * The traveler a private place belongs to: the explicit owner, or (older documents) the first
 * traveler in plan order who starts there. Travelers who were later pointed at someone else's
 * place (joiners before per-traveler origins existed) never count as its owner.
 */
export function privatePlaceOwner(doc: PlanDocument, placeId: string): string | null {
  const p = doc.places.find((x) => x.id === placeId);
  if (!p?.private) return null;
  return p.ownerTravelerId ?? doc.travelers.find((t) => t.originPlaceId === placeId)?.id ?? null;
}

/** Route points closer than this to someone else's private place are replaced by its rounded point. */
const PRIVATE_RADIUS_KM = 2;
const round1 = (n: number) => Math.round(n * 10) / 10;
function km(a: readonly [number, number], b: readonly [number, number]): number {
  const R = 6371;
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLng = (b[0] - a[0]) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * Privacy boundary. Shared documents never contain private inputs; this module adds the
 * view-specific redaction (private places, and the route points near them) and loads private
 * inputs only for authorised server-side computation.
 */
export function sanitizeDocFor(doc: PlanDocument, viewerTravelerId: string | null): PlanDocument {
  const hidden = doc.places.filter(
    (p) => p.private && (!viewerTravelerId || privatePlaceOwner(doc, p.id) !== viewerTravelerId),
  );
  if (!hidden.length) return doc;
  const hiddenIds = new Set(hidden.map((p) => p.id));
  const rounded = (p: { lngLat: readonly [number, number] }) =>
    [round1(p.lngLat[0]), round1(p.lngLat[1])] as const;
  return {
    ...doc,
    places: doc.places.map((p) =>
      hiddenIds.has(p.id)
        ? {
            ...p,
            name: 'Home area (private)',
            lngLat: rounded(p),
            provenance: { label: 'user_supplied' as const, source: 'Private, shown rounded' },
          }
        : p,
    ),
    // Route geometry would otherwise start or end at the exact home coordinate.
    routes: doc.routes.map((r) => {
      let changed = false;
      const coords: (readonly [number, number])[] = [];
      for (const pt of r.coordinates) {
        const near = hidden.find((h) => km(pt, h.lngLat) < PRIVATE_RADIUS_KM);
        const next = near ? rounded(near) : pt;
        if (near) changed = true;
        const last = coords.at(-1);
        if (!last || last[0] !== next[0] || last[1] !== next[1]) coords.push(next);
      }
      if (!changed) return r;
      return { ...r, coordinates: coords.length > 1 ? coords : [...coords, ...coords] };
    }),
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

/** Other travelers' ceilings are compared at this resolution (₹1,000 in minor units). */
export const CEILING_STEP_MINOR = 100_000;

/**
 * Private inputs as one viewer may have them applied (F04: minimise inference through repeated
 * queries). The viewer's own ceiling stays exact; every other ceiling is rounded down to a
 * ₹1,000 step, so no sequence of previews, edits, comparisons or stress runs can locate it more
 * precisely than its step. Rounding down errs on the side of warning early. Pass null when the
 * result is shared with the whole trip (every ceiling is rounded).
 */
export function privateInputsFor(
  priv: PrivateInputs,
  viewerTravelerId: string | null,
): PrivateInputs {
  return {
    budgets: Object.fromEntries(
      Object.entries(priv.budgets).map(([id, m]) => [
        id,
        id === viewerTravelerId
          ? m
          : {
              ...m,
              amountMinor: Math.floor(m.amountMinor / CEILING_STEP_MINOR) * CEILING_STEP_MINOR,
            },
      ]),
    ),
  };
}

export function sampleBudgets(doc: PlanDocument, rupees: number): PrivateInputs {
  return {
    budgets: Object.fromEntries(doc.travelers.map((t) => [t.id, major(rupees, doc.currency)])),
  };
}
