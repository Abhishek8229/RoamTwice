import type {
  Charge,
  PlanDocument,
  PlanEvent,
  Place,
  Provenance,
  Traveler,
} from '@roamtwice/domain';

/**
 * Performance fixture (brief section 16): a deterministic seven-day, ten-traveler plan with about
 * 100 events, charges and levers. SYNTHETIC: used only for measurements, never shown as a trip.
 */
const Z = 'Asia/Kolkata';
const p: Provenance = { label: 'simulated', source: 'RoamTwice performance fixture (synthetic)' };
const COLORS = ['#ff6b4a', '#ffc145', '#4ad6a7', '#5aa9ff', '#c38bff', '#ff8fc7', '#9be15d'];

export function largePlan(opts: { days?: number; travelers?: number; stopsPerDay?: number } = {}) {
  const days = opts.days ?? 7;
  const n = opts.travelers ?? 10;
  const stops = opts.stopsPerDay ?? 7;
  const places: Place[] = [
    {
      id: 'stay',
      name: 'Stay (synthetic)',
      kind: 'stay',
      lngLat: [75.8, 26.92],
      zone: Z,
      provenance: p,
    },
  ];
  for (let i = 0; i < 14; i++)
    places.push({
      id: `pl-${i}`,
      name: `Stop ${i + 1} (synthetic)`,
      kind: i % 3 === 0 ? 'food' : 'attraction',
      lngLat: [75.75 + (i % 5) * 0.02, 26.88 + Math.floor(i / 5) * 0.02],
      zone: Z,
      hours:
        i % 4 === 0 ? { rules: [{ open: '09:00', close: '18:00' }], provenance: p } : undefined,
      provenance: p,
    });
  const travelers: Traveler[] = Array.from({ length: n }, (_, i) => ({
    id: `pt-${i + 1}`,
    name: `Traveler ${i + 1}`,
    originPlaceId: 'stay',
    color: COLORS[i % COLORS.length]!,
    ...(i % 4 === 0 ? { maxWalkMinPerDay: 90 } : {}),
  }));
  const all = travelers.map((t) => t.id);
  const half = all.filter((_, i) => i % 2 === 0);
  const events: PlanEvent[] = [];
  const charges: Charge[] = [];
  for (let d = 0; d < days; d++) {
    const dayId = `d${d + 1}`;
    let prev: string | null = null;
    let at = 'stay';
    for (let s = 0; s < stops; s++) {
      const to = `pl-${(d * 3 + s) % 14}`;
      const move: PlanEvent = {
        id: `${dayId}-move-${s}`,
        dayId,
        kind: 'transit',
        title: `Cab to stop ${s + 1}`,
        fromPlaceId: at,
        toPlaceId: to,
        mode: s % 3 === 2 ? 'walk' : 'cab',
        attendees: s % 5 === 4 ? half : all,
        after: prev ? [prev] : [],
        durationMin: 15 + ((d + s) % 4) * 5,
        provenance: p,
      };
      const visit: PlanEvent = {
        id: `${dayId}-stop-${s}`,
        dayId,
        kind: s === 3 ? 'meal' : 'activity',
        title: s === 3 ? `Lunch, day ${d + 1}` : `Visit ${s + 1}, day ${d + 1}`,
        placeId: to,
        attendees: move.attendees,
        after: [move.id],
        durationMin: s === 3 ? 60 : 45 + ((d * s) % 3) * 15,
        experience: true,
        optional: s === stops - 1,
        provenance: p,
      };
      events.push(move, visit);
      charges.push({
        id: `ch-${visit.id}`,
        title: visit.title,
        category: s === 3 ? 'food' : 'activity',
        amount: { amountMinor: (200 + s * 50) * 100, currency: 'INR' },
        basis: 'per_person',
        beneficiaries: visit.attendees,
        eventId: visit.id,
        paidAt: 'event',
        status: 'estimate',
        provenance: p,
      });
      prev = visit.id;
      at = to;
    }
  }
  charges.push({
    id: 'stay-main',
    title: 'Stay (synthetic)',
    category: 'stay',
    amount: { amountMinor: 30_000_00, currency: 'INR' },
    basis: 'shared_equal',
    beneficiaries: all,
    paidAt: 'before_trip',
    status: 'quote',
    provenance: p,
  });
  const plan: PlanDocument = {
    schemaVersion: 1,
    id: 'perf-large',
    title: `Performance fixture (${days} days, ${n} travelers, synthetic)`,
    currency: 'INR',
    zone: Z,
    sample: true,
    travelers,
    places,
    days: Array.from({ length: days }, (_, d) => ({
      id: `d${d + 1}`,
      date: `2027-03-${String(d + 1).padStart(2, '0')}`,
      label: `Day ${d + 1}`,
      startTime: '09:00',
    })),
    events,
    charges,
    levers: Array.from({ length: days }, (_, d) => ({
      id: `skip-d${d + 1}-last`,
      kind: 'event.skip' as const,
      eventId: `d${d + 1}-stop-${stops - 1}`,
      label: `Skip the last stop on day ${d + 1}`,
    })),
    routes: [],
  };
  return plan;
}
