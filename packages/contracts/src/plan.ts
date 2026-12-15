import { z } from 'zod';

/** Runtime schema for PlanDocument (mirrors @roamtwice/domain plan.ts). Server validates every write. */
const id = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9._:-]+$/);
const clock = z.string().regex(/^\d{1,2}:\d{2}$/);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const zone = z.string().min(3).max(64);
const lngLat = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const label = z.enum([
  'confirmed',
  'user_supplied',
  'provider_reported',
  'estimated',
  'simulated',
  'unknown',
]);
const mode = z.enum(['walk', 'cab', 'auto', 'car', 'bus', 'train', 'metro', 'flight']);

export const ProvenanceSchema = z.object({
  label,
  source: z.string().min(1).max(300),
  retrievedAt: z.string().max(40).optional(),
  effective: z.string().max(60).optional(),
  confirmedBy: z.string().max(120).optional(),
  note: z.string().max(500).optional(),
  maxAgeHours: z.number().nonnegative().optional(),
});

export const MoneySchema = z.object({
  amountMinor: z.number().int().refine(Number.isSafeInteger),
  currency: z.string().length(3),
});

const openingRule = z.object({
  days: z.array(z.number().int().min(1).max(7)).optional(),
  open: clock,
  close: clock,
  lastEntry: clock.optional(),
});

export const PlaceSchema = z.object({
  id,
  name: z.string().min(1).max(200),
  kind: z.enum([
    'city',
    'home',
    'station',
    'bus_stand',
    'airport',
    'stay',
    'attraction',
    'food',
    'cafe',
    'market',
    'viewpoint',
    'outdoor',
  ]),
  lngLat,
  zone,
  hours: z
    .object({
      rules: z.array(openingRule).max(20),
      exceptions: z
        .array(
          z.object({
            date: isoDate,
            closed: z.boolean().optional(),
            rules: z.array(openingRule).optional(),
          }),
        )
        .max(60)
        .optional(),
      provenance: ProvenanceSchema,
    })
    .nullable()
    .optional(),
  outdoor: z.boolean().optional(),
  private: z.boolean().optional(),
  ownerTravelerId: z.string().max(120).optional(),
  provenance: ProvenanceSchema,
});

export const TravelerSchema = z.object({
  id,
  name: z.string().min(1).max(80),
  originPlaceId: id,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  returnDeadline: z.object({ date: isoDate, time: clock, zone }).nullable().optional(),
  avoidOvernight: z.array(mode).optional(),
  avoidOvernightHard: z.boolean().optional(),
  maxContinuousSittingMin: z.number().int().positive().max(2000).optional(),
  maxWalkMinPerDay: z.number().int().positive().max(1440).optional(),
  restMinPerDay: z.number().int().positive().max(600).optional(),
});

export const EventSchema = z.object({
  id,
  dayId: id,
  kind: z.enum([
    'depart',
    'transit',
    'transfer',
    'wait',
    'meet',
    'checkin',
    'checkout',
    'activity',
    'meal',
    'rest',
    'arrive',
  ]),
  title: z.string().min(1).max(200),
  placeId: id.optional(),
  fromPlaceId: id.optional(),
  toPlaceId: id.optional(),
  mode: mode.optional(),
  routeId: id.optional(),
  attendees: z.array(id).max(50),
  after: z.array(id).max(20),
  durationMin: z.number().int().min(0).max(4320).nullable(),
  minDurationMin: z.number().int().min(0).max(4320).optional(),
  fixedStart: clock.optional(),
  bufferBeforeMin: z.number().int().min(0).max(600).optional(),
  notBefore: clock.optional(),
  optional: z.boolean().optional(),
  experience: z.boolean().optional(),
  weatherSensitive: z.boolean().optional(),
  bookingId: z.string().max(120).optional(),
  provenance: ProvenanceSchema,
  note: z.string().max(1000).optional(),
});

export const ChargeSchema = z.object({
  id,
  title: z.string().min(1).max(200),
  category: z.enum(['stay', 'transport', 'food', 'activity', 'shopping', 'other']),
  amount: MoneySchema.nullable(),
  basis: z.enum(['per_person', 'shared_equal', 'per_room']),
  roomCapacity: z.number().int().positive().optional(),
  capacity: z.number().int().nonnegative().optional(),
  beneficiaries: z.array(id).max(50),
  eventId: id.optional(),
  paidAt: z.enum(['before_trip', 'event']),
  refundable: z.boolean().optional(),
  cancellationPenaltyMinor: z.number().int().nonnegative().optional(),
  status: z.enum(['estimate', 'quote', 'booked', 'paid']),
  alternativeTo: id.optional(),
  provenance: ProvenanceSchema,
});

export const LeverSchema = z.discriminatedUnion('kind', [
  z.object({
    id,
    kind: z.literal('charge.swap'),
    chargeId: id,
    replacementChargeId: id,
    label: z.string().max(200),
  }),
  z.object({ id, kind: z.literal('event.skip'), eventId: id, label: z.string().max(200) }),
  z.object({
    id,
    kind: z.literal('event.shorten'),
    eventId: id,
    minutes: z.number().int().positive().max(600),
    label: z.string().max(200),
  }),
]);

export const RouteSchema = z.object({
  id,
  mode,
  coordinates: z.array(lngLat).min(2).max(5000),
  geometrySource: z.enum(['osm', 'schematic', 'provider']),
  provenance: ProvenanceSchema,
});

export const PlanDocumentSchema = z
  .object({
    schemaVersion: z.literal(1),
    id,
    title: z.string().min(1).max(200),
    currency: z.string().length(3),
    zone,
    sample: z.boolean(),
    travelers: z.array(TravelerSchema).min(1).max(50),
    places: z.array(PlaceSchema).max(500),
    days: z
      .array(z.object({ id, date: isoDate, label: z.string().max(80), startTime: clock }))
      .min(1)
      .max(60),
    events: z.array(EventSchema).max(1000),
    charges: z.array(ChargeSchema).max(1000),
    levers: z.array(LeverSchema).max(64),
    routes: z.array(RouteSchema).max(400),
  })
  .superRefine((doc, ctx) => {
    const unique = (label: string, ids: string[]) => {
      const seen = new Set<string>();
      for (const x of ids) {
        if (seen.has(x)) ctx.addIssue({ code: 'custom', message: `Duplicate ${label} id ${x}` });
        seen.add(x);
      }
      return seen;
    };
    const travelers = unique(
      'traveler',
      doc.travelers.map((t) => t.id),
    );
    const places = unique(
      'place',
      doc.places.map((p) => p.id),
    );
    const days = unique(
      'day',
      doc.days.map((d) => d.id),
    );
    const events = unique(
      'event',
      doc.events.map((e) => e.id),
    );
    unique(
      'charge',
      doc.charges.map((c) => c.id),
    );
    for (const e of doc.events) {
      if (!days.has(e.dayId))
        ctx.addIssue({ code: 'custom', message: `Event ${e.id} references unknown day` });
      for (const a of e.attendees)
        if (!travelers.has(a))
          ctx.addIssue({ code: 'custom', message: `Event ${e.id} references unknown traveler` });
      for (const p of e.after)
        if (!events.has(p))
          ctx.addIssue({ code: 'custom', message: `Event ${e.id} depends on unknown event` });
      for (const p of [e.placeId, e.fromPlaceId, e.toPlaceId])
        if (p && !places.has(p))
          ctx.addIssue({ code: 'custom', message: `Event ${e.id} references unknown place` });
    }
    for (const c of doc.charges) {
      for (const b of c.beneficiaries)
        if (!travelers.has(b))
          ctx.addIssue({ code: 'custom', message: `Charge ${c.id} references unknown traveler` });
      if (c.eventId && !events.has(c.eventId))
        ctx.addIssue({ code: 'custom', message: `Charge ${c.id} references unknown event` });
    }
  });

export type PlanDocumentInput = z.infer<typeof PlanDocumentSchema>;
