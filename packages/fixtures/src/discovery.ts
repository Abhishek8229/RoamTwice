import {
  toInstant,
  type DestinationCandidate,
  type GroupTraveler,
  type JourneyOption,
  type Mode,
  type Provenance,
} from '@roamtwice/domain';
import { GROUP_CANDIDATES, GROUP_TRAVELERS, GROUP_ZONE } from './groupTrip';

/**
 * Discovery dataset for budget-first, fixed-time and surprise searches (F01).
 * SYNTHETIC SAMPLE built on the reference group corridors (Thu 11 – Mon 15 Feb 2027):
 * - the group candidates unchanged, plus weekend departures from Delhi that reuse the same
 *   corridor fare estimates and journey lengths on another day;
 * - Agra, reachable from Delhi only, whose fares and stay costs are deliberately unknown
 *   (`costMinor: null`) so searches must say "can't confirm it fits" rather than guess.
 */
export const DISCOVERY_WEEK = {
  start: '2027-02-11',
  end: '2027-02-15',
  label: 'Thu 11 – Mon 15 Feb 2027',
} as const;

const Z = GROUP_ZONE;
const at = (date: string, time: string) => toInstant({ date, time, zone: Z }, 'compatible');
const est = (note: string): Provenance => ({
  label: 'estimated',
  source: 'RoamTwice sample estimate (synthetic)',
  retrievedAt: '2026-01-15T00:00:00Z',
  note,
});

type Leg = [
  mode: Mode,
  from: string,
  to: string,
  depDate: string,
  dep: string,
  arrDate: string,
  arr: string,
  rupees: number | null,
];

const DELHI_IDS = ['friend-1', 'friend-2', 'friend-3'];

function delhiOptions(
  prefix: string,
  direction: 'out' | 'back',
  legs: Leg[],
  note: string,
): JourneyOption[] {
  return DELHI_IDS.map((travelerId) => ({
    id: `${prefix}-${travelerId}`,
    travelerId,
    direction,
    legs: legs.map(([mode, fromName, toName, dd, dt, ad, atm, rupees]) => ({
      mode,
      fromName,
      toName,
      depart: at(dd, dt),
      arrive: at(ad, atm),
      costMinor: rupees === null ? null : rupees * 100,
      provenance: est(note),
    })),
  }));
}

/** Saturday departures from Delhi: same fare estimates and journey length as the group's weekday trains. */
const WEEKEND_EXTRAS: Readonly<Record<string, JourneyOption[]>> = {
  rishikesh: delhiOptions(
    'rk-out-sat',
    'out',
    [
      ['train', 'New Delhi', 'Haridwar', '2027-02-13', '09:30', '2027-02-13', '14:10', 450],
      ['bus', 'Haridwar', 'Rishikesh', '2027-02-13', '14:45', '2027-02-13', '15:45', 60],
    ],
    'Saturday day train + local bus (same fare estimate as the Friday train)',
  ),
  mussoorie: delhiOptions(
    'ms-out-sat',
    'out',
    [
      ['train', 'New Delhi', 'Dehradun', '2027-02-13', '09:20', '2027-02-13', '13:55', 1150],
      ['car', 'Dehradun', 'Mussoorie', '2027-02-13', '14:15', '2027-02-13', '15:30', 250],
    ],
    'Saturday fast train + shared cab (same fare estimate as the Thursday train)',
  ),
};

/** Agra: journey times are estimates; fares and stay costs are not in the sample data. */
const agra: DestinationCandidate = {
  id: 'agra',
  name: 'Agra',
  region: 'Uttar Pradesh',
  lngLat: [78.0081, 27.1767],
  zone: Z,
  tags: ['culture', 'food', 'heritage', 'history'],
  localCostPerPersonMinor: null,
  weatherConfidence: 'unknown',
  localTransferMin: 20,
  provenance: est('Journey times only; fares and stay costs are unknown in the sample data'),
  options: [
    ...delhiOptions(
      'ag-out',
      'out',
      [['train', 'New Delhi', 'Agra Cantt', '2027-02-13', '10:00', '2027-02-13', '12:30', null]],
      'Saturday morning train; fare not in the sample data',
    ),
    ...delhiOptions(
      'ag-back',
      'back',
      [['train', 'Agra Cantt', 'New Delhi', '2027-02-14', '17:00', '2027-02-14', '19:30', null]],
      'Sunday evening train; fare not in the sample data',
    ),
  ],
};

export const DISCOVERY_CANDIDATES: DestinationCandidate[] = [
  ...GROUP_CANDIDATES.map((c) => ({
    ...c,
    options: [...c.options, ...(WEEKEND_EXTRAS[c.id] ?? [])],
  })),
  agra,
];

/** Which sample traveler's journeys stand in for a traveler from each supported origin. */
const ORIGIN_SLOTS: Readonly<Record<string, readonly string[]>> = {
  Delhi: DELHI_IDS,
  Lucknow: ['friend-4'],
  Jaipur: ['friend-5'],
};
export const DISCOVERY_ORIGINS: readonly string[] = Object.keys(ORIGIN_SLOTS);
const MAX_PARTY = 12;

export interface DiscoveryParty {
  readonly travelers: GroupTraveler[];
  readonly candidates: DestinationCandidate[];
  /** True for the reference group (Delhi ×3, Lucknow, Jaipur), which keeps its named friends. */
  readonly canonical: boolean;
}

/**
 * Build the travelers for an interpreted party and give each one the sample journeys of the
 * matching origin. The reference group keeps its named friends and limits; any other party gets
 * neutral names, the origin's sample availability and no invented preferences.
 */
export function discoveryParty(
  origins: readonly { city: string; count: number }[],
): DiscoveryParty {
  const counts: Record<string, number> = {};
  for (const o of origins) counts[o.city] = (counts[o.city] ?? 0) + o.count;
  const canonical =
    Object.keys(counts).length === 3 &&
    counts.Delhi === 3 &&
    counts.Lucknow === 1 &&
    counts.Jaipur === 1;
  if (canonical) return { travelers: GROUP_TRAVELERS, candidates: DISCOVERY_CANDIDATES, canonical };

  const total = Object.values(counts).reduce((a, n) => a + n, 0);
  const travelers: (GroupTraveler & { template: string })[] = [];
  for (const [city, count] of Object.entries(counts)) {
    const slots = ORIGIN_SLOTS[city];
    if (!slots) continue;
    for (let k = 0; k < count && travelers.length < MAX_PARTY; k++) {
      const template = slots[0]!;
      const base = GROUP_TRAVELERS.find((t) => t.id === template)!;
      travelers.push({
        id: slots[k] ?? `${city.toLowerCase()}-${k + 1}`,
        name: total === 1 ? `You (${city})` : `Traveler ${travelers.length + 1} (${city})`,
        earliestDepart: base.earliestDepart,
        returnDeadline: base.returnDeadline,
        template,
      });
    }
  }
  const candidates = DISCOVERY_CANDIDATES.map((c) => ({
    ...c,
    options: travelers.flatMap((t) =>
      c.options
        .filter((o) => o.travelerId === t.template)
        .map((o) => ({
          ...o,
          id: o.id.includes(t.template) ? o.id.replace(t.template, t.id) : `${o.id}:${t.id}`,
          travelerId: t.id,
        })),
    ),
  }));
  return {
    travelers: travelers.map(({ template: _template, ...t }) => t),
    candidates,
    canonical,
  };
}
