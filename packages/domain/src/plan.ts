import type { Money } from './money';
import type { Provenance } from './provenance';

export type LngLat = readonly [number, number];

export type Mode = 'walk' | 'cab' | 'auto' | 'car' | 'bus' | 'train' | 'metro' | 'flight';

export type EventKind =
  | 'depart'
  | 'transit'
  | 'transfer'
  | 'wait'
  | 'meet'
  | 'checkin'
  | 'checkout'
  | 'activity'
  | 'meal'
  | 'rest'
  | 'arrive';

export type PlaceKind =
  | 'city'
  | 'home'
  | 'station'
  | 'bus_stand'
  | 'airport'
  | 'stay'
  | 'attraction'
  | 'food'
  | 'cafe'
  | 'market'
  | 'viewpoint'
  | 'outdoor';

export interface OpeningRule {
  /** ISO weekdays (1 = Monday … 7 = Sunday). Omitted means every day. */
  readonly days?: readonly number[];
  readonly open: string;
  /** May exceed 24:00 for after-midnight closing, e.g. "25:30". */
  readonly close: string;
  readonly lastEntry?: string;
}

export interface OpeningException {
  readonly date: string;
  readonly closed?: boolean;
  readonly rules?: readonly OpeningRule[];
}

export interface OpeningHours {
  readonly rules: readonly OpeningRule[];
  readonly exceptions?: readonly OpeningException[];
  readonly provenance: Provenance;
}

export interface Place {
  readonly id: string;
  readonly name: string;
  readonly kind: PlaceKind;
  readonly lngLat: LngLat;
  readonly zone: string;
  /** null = hours unknown; undefined = not applicable (always accessible). */
  readonly hours?: OpeningHours | null;
  readonly outdoor?: boolean;
  /** Private places (homes) are never included in shared or public payloads. */
  readonly private?: boolean;
  /** The traveler a private place belongs to; only they see it exactly or may change it. */
  readonly ownerTravelerId?: string;
  readonly provenance: Provenance;
}

export interface Traveler {
  readonly id: string;
  readonly name: string;
  readonly originPlaceId: string;
  readonly color: string;
  /** Latest local arrival home, if any. */
  readonly returnDeadline?: {
    readonly date: string;
    readonly time: string;
    readonly zone: string;
  } | null;
  /** Modes this traveler will not use overnight (between 23:00 and 05:00 local). */
  readonly avoidOvernight?: readonly Mode[];
  readonly avoidOvernightHard?: boolean;
  /** Longest acceptable uninterrupted sitting time in minutes (F08). */
  readonly maxContinuousSittingMin?: number;
  /** Comfortable walking minutes per day (F08). */
  readonly maxWalkMinPerDay?: number;
  /** Free time wanted each day, as rest stops or gaps between stops (F08). */
  readonly restMinPerDay?: number;
}

export interface Day {
  readonly id: string;
  readonly date: string;
  readonly label: string;
  /** Planned local start of the first flexible event of the day. */
  readonly startTime: string;
}

export interface PlanEvent {
  readonly id: string;
  readonly dayId: string;
  readonly kind: EventKind;
  readonly title: string;
  /** Stationary events happen at a place. */
  readonly placeId?: string;
  /** Movement events go between places. */
  readonly fromPlaceId?: string;
  readonly toPlaceId?: string;
  readonly mode?: Mode;
  readonly routeId?: string;
  /** Traveler IDs expected to attend. Withdrawn travelers are removed at evaluation time. */
  readonly attendees: readonly string[];
  /** Predecessor event IDs. Events without predecessors start at their day's start. */
  readonly after: readonly string[];
  /** null means unknown duration — uncertainty propagates until a fixed anchor. */
  readonly durationMin: number | null;
  readonly minDurationMin?: number;
  /** Fixed local departure/start (a booking). Never slides later. */
  readonly fixedStart?: string;
  /** Required slack between predecessors' end and the fixed start, in minutes. */
  readonly bufferBeforeMin?: number;
  /** Earliest local start (e.g. a reservation slot). */
  readonly notBefore?: string;
  readonly optional?: boolean;
  /** Counts toward experience time (activities and meals by default). */
  readonly experience?: boolean;
  readonly weatherSensitive?: boolean;
  readonly bookingId?: string;
  readonly provenance: Provenance;
  readonly note?: string;
}

export type ChargeBasis = 'per_person' | 'shared_equal' | 'per_room';
export type ChargeStatus = 'estimate' | 'quote' | 'booked' | 'paid';
export type ChargeCategory = 'stay' | 'transport' | 'food' | 'activity' | 'shopping' | 'other';

export interface Charge {
  readonly id: string;
  readonly title: string;
  readonly category: ChargeCategory;
  /** null = unknown amount. Known subtotal is shown and the omission is flagged. */
  readonly amount: Money | null;
  readonly basis: ChargeBasis;
  readonly roomCapacity?: number;
  /** Beds or seats provided by one unit (used for capacity checks). */
  readonly capacity?: number;
  readonly beneficiaries: readonly string[];
  /** Charge disappears if its event is skipped; spent at the event's start. */
  readonly eventId?: string;
  /** 'before_trip' means already spent when playback starts. */
  readonly paidAt: 'before_trip' | 'event';
  readonly refundable?: boolean;
  /** Per-person amount a withdrawing beneficiary still owes (minor units). */
  readonly cancellationPenaltyMinor?: number;
  readonly status: ChargeStatus;
  /** Alternative charges are inactive until selected by a lever. */
  readonly alternativeTo?: string;
  readonly provenance: Provenance;
}

export type Lever =
  | {
      readonly id: string;
      readonly kind: 'charge.swap';
      readonly chargeId: string;
      readonly replacementChargeId: string;
      readonly label: string;
    }
  | {
      readonly id: string;
      readonly kind: 'event.skip';
      readonly eventId: string;
      readonly label: string;
    }
  | {
      readonly id: string;
      readonly kind: 'event.shorten';
      readonly eventId: string;
      readonly minutes: number;
      readonly label: string;
    };

export interface RouteGeometry {
  readonly id: string;
  readonly mode: Mode;
  readonly coordinates: readonly LngLat[];
  /** 'osm' = derived from OpenStreetMap data, 'schematic' = labelled approximation. */
  readonly geometrySource: 'osm' | 'schematic' | 'provider';
  readonly provenance: Provenance;
}

export interface PlanDocument {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly title: string;
  readonly currency: string;
  readonly zone: string;
  readonly sample: boolean;
  readonly travelers: readonly Traveler[];
  readonly places: readonly Place[];
  readonly days: readonly Day[];
  readonly events: readonly PlanEvent[];
  readonly charges: readonly Charge[];
  readonly levers: readonly Lever[];
  readonly routes: readonly RouteGeometry[];
}

/** Private per-traveler inputs. Never stored in shared documents or sent to other members. */
export interface PrivateInputs {
  readonly budgets: Readonly<Record<string, Money>>;
}

export type Perturbation =
  | { readonly type: 'participant.withdraw'; readonly participantId: string }
  | { readonly type: 'day.delay'; readonly dayId: string; readonly minutes: number }
  | { readonly type: 'event.delay'; readonly eventId: string; readonly minutes: number }
  | { readonly type: 'event.close'; readonly eventId: string }
  | { readonly type: 'weather.rain'; readonly dayId: string; readonly slowdownPct?: number }
  | {
      readonly type: 'budget.reduce';
      readonly participantId?: string;
      readonly amountMinor: number;
    }
  | { readonly type: 'charge.unavailable'; readonly chargeId: string }
  | { readonly type: 'charge.increase'; readonly chargeId: string; readonly pct: number }
  | { readonly type: 'transport.missed'; readonly eventId: string }
  /** What-if: insert an extra experience right after an existing stop (pushes later stops). */
  | {
      readonly type: 'experience.add';
      readonly afterEventId: string;
      readonly title: string;
      readonly durationMin: number;
    };

export type PerturbationType = Perturbation['type'];
