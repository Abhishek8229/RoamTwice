import {
  toInstant,
  type DestinationCandidate,
  type GroupTraveler,
  type JourneyLeg,
  type JourneyOption,
  type Mode,
  type Provenance,
} from '@roamtwice/domain';

/**
 * Reference scenario B — five friends, three origins, four days in February (Section 5).
 * SYNTHETIC SAMPLE: fictional dates (Thu 11 – Mon 15 Feb 2027), estimated fares and durations.
 */
export const GROUP_ZONE = 'Asia/Kolkata';
const Z = GROUP_ZONE;
const est = (note: string): Provenance => ({
  label: 'estimated',
  source: 'RoamTwice sample estimate (synthetic)',
  retrievedAt: '2026-01-15T00:00:00Z',
  note,
});
const at = (date: string, time: string) => toInstant({ date, time, zone: Z }, 'compatible');

export const GROUP_PROMPT =
  'Five college friends want four days in February. Three start in Delhi, one in Lucknow and one in Jaipur. We have ₹8,000 each. We want mountains, adventure, good food and somewhere peaceful. Everyone must be back for Monday morning classes. One person wants to avoid overnight buses. Where can we realistically go?';

export const GROUP_INTERESTS = ['mountains', 'adventure', 'food', 'peaceful'];

export const GROUP_TRAVELERS: GroupTraveler[] = [
  {
    id: 'friend-1',
    name: 'Aditi (Delhi)',
    earliestDepart: at('2027-02-11', '17:00'),
    returnDeadline: at('2027-02-15', '08:00'),
  },
  {
    id: 'friend-2',
    name: 'Rohan (Delhi)',
    earliestDepart: at('2027-02-11', '17:00'),
    returnDeadline: at('2027-02-15', '08:00'),
  },
  {
    id: 'friend-3',
    name: 'Sana (Delhi)',
    earliestDepart: at('2027-02-11', '17:00'),
    returnDeadline: at('2027-02-15', '08:00'),
  },
  {
    id: 'friend-4',
    name: 'Vikram (Lucknow)',
    earliestDepart: at('2027-02-11', '12:00'),
    returnDeadline: at('2027-02-15', '08:00'),
    avoidOvernight: ['bus'],
  },
  {
    id: 'friend-5',
    name: 'Neha (Jaipur)',
    earliestDepart: at('2027-02-11', '12:00'),
    returnDeadline: at('2027-02-15', '08:00'),
  },
];

export const GROUP_BUDGETS: Record<string, number> = Object.fromEntries(
  GROUP_TRAVELERS.map((t) => [t.id, 8000_00]),
);

type LegSpec = [
  mode: Mode,
  from: string,
  to: string,
  depDate: string,
  dep: string,
  arrDate: string,
  arr: string,
  rupees: number | null,
];
function option(
  id: string,
  travelerId: string,
  direction: 'out' | 'back',
  legs: LegSpec[],
  note: string,
): JourneyOption {
  return {
    id,
    travelerId,
    direction,
    legs: legs.map(([mode, fromName, toName, dd, dt, ad, atm, rupees]): JourneyLeg => ({
      mode,
      fromName,
      toName,
      depart: at(dd, dt),
      arrive: at(ad, atm),
      costMinor: rupees === null ? null : rupees * 100,
      provenance: est(note),
    })),
  };
}

const DELHI = ['friend-1', 'friend-2', 'friend-3'];

function forDelhi(
  prefix: string,
  direction: 'out' | 'back',
  legs: LegSpec[],
  note: string,
): JourneyOption[] {
  return DELHI.map((t) => option(`${prefix}-${t}`, t, direction, legs, note));
}

/** Rishikesh: cheap, but the cheapest trains arrive Friday afternoon and leave Sunday morning. */
const rishikesh: DestinationCandidate = {
  id: 'rishikesh',
  name: 'Rishikesh',
  region: 'Uttarakhand',
  lngLat: [78.2676, 30.0869],
  zone: Z,
  tags: ['mountains', 'adventure', 'food', 'peaceful', 'river'],
  localCostPerPersonMinor: 3400_00,
  weatherConfidence: 'good',
  localTransferMin: 30,
  provenance: est('Hostel dorm, meals and a shared rafting slot'),
  options: [
    ...forDelhi(
      'rk-out',
      'out',
      [
        ['train', 'New Delhi', 'Haridwar', '2027-02-12', '06:45', '2027-02-12', '11:25', 450],
        ['bus', 'Haridwar', 'Rishikesh', '2027-02-12', '12:00', '2027-02-12', '13:00', 60],
      ],
      'Day train + local bus',
    ),
    ...forDelhi(
      'rk-back',
      'back',
      [
        ['bus', 'Rishikesh', 'Haridwar', '2027-02-14', '08:30', '2027-02-14', '09:30', 60],
        ['train', 'Haridwar', 'New Delhi', '2027-02-14', '10:00', '2027-02-14', '15:00', 450],
      ],
      'Morning train back',
    ),
    option(
      'rk-out-friend-4',
      'friend-4',
      'out',
      [
        ['train', 'Lucknow', 'Haridwar', '2027-02-11', '21:40', '2027-02-12', '08:15', 520],
        ['bus', 'Haridwar', 'Rishikesh', '2027-02-12', '09:00', '2027-02-12', '10:00', 60],
      ],
      'Overnight sleeper train (not a bus)',
    ),
    option(
      'rk-back-friend-4',
      'friend-4',
      'back',
      [
        ['bus', 'Rishikesh', 'Haridwar', '2027-02-14', '08:30', '2027-02-14', '09:30', 60],
        ['train', 'Haridwar', 'New Delhi', '2027-02-14', '10:00', '2027-02-14', '15:00', 450],
      ],
      'Back to Delhi for classes',
    ),
    option(
      'rk-out-friend-5',
      'friend-5',
      'out',
      [
        ['train', 'Jaipur', 'Haridwar', '2027-02-11', '22:15', '2027-02-12', '10:50', 560],
        ['bus', 'Haridwar', 'Rishikesh', '2027-02-12', '11:30', '2027-02-12', '12:30', 60],
      ],
      'Overnight train',
    ),
    option(
      'rk-back-friend-5',
      'friend-5',
      'back',
      [
        ['bus', 'Rishikesh', 'Haridwar', '2027-02-14', '08:30', '2027-02-14', '09:30', 60],
        ['train', 'Haridwar', 'New Delhi', '2027-02-14', '10:00', '2027-02-14', '15:00', 450],
      ],
      'Back to Delhi for classes',
    ),
  ],
};

/** Mussoorie: dearer stays and faster trains give a long weekend together. */
const mussoorie: DestinationCandidate = {
  id: 'mussoorie',
  name: 'Mussoorie & Dhanaulti',
  region: 'Uttarakhand',
  lngLat: [78.0644, 30.4598],
  zone: Z,
  tags: ['mountains', 'food', 'peaceful', 'views'],
  localCostPerPersonMinor: 4300_00,
  weatherConfidence: 'mixed',
  localTransferMin: 30,
  provenance: est('Guesthouse, meals and shared taxi to Dhanaulti'),
  options: [
    ...forDelhi(
      'ms-out',
      'out',
      [
        ['train', 'New Delhi', 'Dehradun', '2027-02-11', '17:50', '2027-02-11', '22:25', 1150],
        ['car', 'Dehradun', 'Mussoorie', '2027-02-11', '22:45', '2027-02-11', '23:59', 250],
      ],
      'Evening fast train + shared cab',
    ),
    ...forDelhi(
      'ms-back',
      'back',
      [
        ['car', 'Mussoorie', 'Dehradun', '2027-02-14', '15:00', '2027-02-14', '16:15', 250],
        ['train', 'Dehradun', 'New Delhi', '2027-02-14', '17:00', '2027-02-14', '22:45', 1150],
      ],
      'Sunday evening fast train',
    ),
    option(
      'ms-out-friend-4',
      'friend-4',
      'out',
      [
        ['train', 'Lucknow', 'Dehradun', '2027-02-11', '19:30', '2027-02-12', '07:10', 690],
        ['car', 'Dehradun', 'Mussoorie', '2027-02-12', '07:30', '2027-02-12', '08:45', 250],
      ],
      'Overnight sleeper train',
    ),
    option(
      'ms-back-friend-4',
      'friend-4',
      'back',
      [
        ['car', 'Mussoorie', 'Dehradun', '2027-02-14', '15:00', '2027-02-14', '16:15', 250],
        ['train', 'Dehradun', 'New Delhi', '2027-02-14', '17:00', '2027-02-14', '22:45', 1150],
      ],
      'Sunday evening fast train',
    ),
    option(
      'ms-out-friend-5',
      'friend-5',
      'out',
      [
        ['train', 'Jaipur', 'Dehradun', '2027-02-11', '18:00', '2027-02-12', '06:30', 780],
        ['car', 'Dehradun', 'Mussoorie', '2027-02-12', '07:00', '2027-02-12', '08:15', 250],
      ],
      'Overnight train',
    ),
    option(
      'ms-back-friend-5',
      'friend-5',
      'back',
      [
        ['car', 'Mussoorie', 'Dehradun', '2027-02-14', '15:00', '2027-02-14', '16:15', 250],
        ['train', 'Dehradun', 'New Delhi', '2027-02-14', '17:00', '2027-02-14', '22:45', 1150],
      ],
      'Sunday evening fast train',
    ),
  ],
};

/** Kasol: only reachable by overnight bus within the window — infeasible for the bus-averse traveler. */
const kasol: DestinationCandidate = {
  id: 'kasol',
  name: 'Kasol (Parvati Valley)',
  region: 'Himachal Pradesh',
  lngLat: [77.315, 32.01],
  zone: Z,
  tags: ['mountains', 'adventure', 'peaceful', 'trekking'],
  localCostPerPersonMinor: 3000_00,
  weatherConfidence: 'poor',
  localTransferMin: 30,
  provenance: est('Hostel and meals; February snow can close the Kheerganga trail'),
  options: [
    ...forDelhi(
      'ks-out',
      'out',
      [
        [
          'bus',
          'Delhi (Kashmere Gate)',
          'Bhuntar',
          '2027-02-11',
          '19:30',
          '2027-02-12',
          '07:30',
          1400,
        ],
        ['bus', 'Bhuntar', 'Kasol', '2027-02-12', '08:00', '2027-02-12', '09:30', 100],
      ],
      'Overnight Volvo bus',
    ),
    ...forDelhi(
      'ks-back',
      'back',
      [
        ['bus', 'Kasol', 'Bhuntar', '2027-02-14', '15:00', '2027-02-14', '16:30', 100],
        [
          'bus',
          'Bhuntar',
          'Delhi (Kashmere Gate)',
          '2027-02-14',
          '17:30',
          '2027-02-15',
          '06:00',
          1400,
        ],
      ],
      'Overnight Volvo bus',
    ),
    option(
      'ks-out-friend-4',
      'friend-4',
      'out',
      [
        ['train', 'Lucknow', 'New Delhi', '2027-02-11', '12:30', '2027-02-11', '18:45', 600],
        [
          'bus',
          'Delhi (Kashmere Gate)',
          'Bhuntar',
          '2027-02-11',
          '19:30',
          '2027-02-12',
          '07:30',
          1400,
        ],
        ['bus', 'Bhuntar', 'Kasol', '2027-02-12', '08:00', '2027-02-12', '09:30', 100],
      ],
      'Day train, then overnight bus',
    ),
    option(
      'ks-back-friend-4',
      'friend-4',
      'back',
      [
        ['bus', 'Kasol', 'Bhuntar', '2027-02-14', '15:00', '2027-02-14', '16:30', 100],
        [
          'bus',
          'Bhuntar',
          'Delhi (Kashmere Gate)',
          '2027-02-14',
          '17:30',
          '2027-02-15',
          '06:00',
          1400,
        ],
      ],
      'Overnight Volvo bus',
    ),
    option(
      'ks-out-friend-5',
      'friend-5',
      'out',
      [
        ['bus', 'Jaipur', 'Bhuntar', '2027-02-11', '16:00', '2027-02-12', '08:30', 1600],
        ['bus', 'Bhuntar', 'Kasol', '2027-02-12', '09:00', '2027-02-12', '10:30', 100],
      ],
      'Overnight bus',
    ),
    option(
      'ks-back-friend-5',
      'friend-5',
      'back',
      [
        ['bus', 'Kasol', 'Bhuntar', '2027-02-14', '15:00', '2027-02-14', '16:30', 100],
        [
          'bus',
          'Bhuntar',
          'Delhi (Kashmere Gate)',
          '2027-02-14',
          '17:30',
          '2027-02-15',
          '06:00',
          1400,
        ],
      ],
      'Overnight Volvo bus',
    ),
  ],
};

export const GROUP_CANDIDATES: DestinationCandidate[] = [rishikesh, mussoorie, kasol];

/** Changing one deadline (Aditi must be home by Sunday 20:00) eliminates the Sunday-night Mussoorie return. */
export function withEarlierDeadline(travelers: readonly GroupTraveler[]): GroupTraveler[] {
  return travelers.map((t) =>
    t.id === 'friend-1' ? { ...t, returnDeadline: at('2027-02-14', '20:00') } : t,
  );
}
