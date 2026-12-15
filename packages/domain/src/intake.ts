/**
 * Deterministic natural-language intake (model-free path, F01). Extracts structured
 * constraints with the source text span for each field, separates hard constraints from
 * preferences, and lists the questions that change feasibility. Never invents dates or fares.
 */
import { hash53 } from './hash';
import { formatMoney } from './money';
import {
  rankDestinations,
  type DestinationCandidate,
  type GroupTraveler,
  type JourneyOption,
  type RankedDestination,
} from './ranking';
import { addDays, formatDayClock, formatDuration, MINUTE, toInstant, toLocal } from './time';

export interface Extracted<T> {
  readonly value: T;
  readonly span: string;
  readonly confidence: 'high' | 'medium' | 'low';
  readonly kind: 'hard' | 'soft' | 'assumption';
  /** Who proposed it. Model proposals are never stronger than an assumption until confirmed. */
  readonly origin?: 'parser' | 'model';
}

export interface OriginGroup {
  readonly city: string;
  readonly count: number;
}

export interface Interpretation {
  readonly partySize?: Extracted<number>;
  readonly origins: readonly Extracted<OriginGroup>[];
  readonly budgetPerPerson?: Extracted<{ amountMinor: number; currency: string }>;
  readonly durationDays?: Extracted<number>;
  readonly month?: Extracted<string>;
  readonly destination?: Extracted<string>;
  readonly interests: readonly Extracted<string>[];
  readonly constraints: readonly Extracted<{ type: string; detail: string }>[];
  /** "I have ₹X, where can we go?": the budget drives discovery instead of a destination. */
  readonly budgetFirst?: Extracted<BudgetFirstIntent>;
  /** "Saturday 9am to Sunday 8pm" / "two days from Friday evening" (local wall-clock, no date). */
  readonly timeWindow?: Extracted<TimeWindowIntent>;
  /** "Surprise me": pick one destination from those that pass every rule. */
  readonly surprise?: Extracted<true>;
  readonly questions: readonly {
    id: string;
    question: string;
    why: string;
    options?: readonly string[];
  }[];
  readonly unparsed: string;
}

export const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export interface WeekTime {
  readonly weekday: Weekday;
  /** Local "HH:MM". */
  readonly time: string;
}

export interface TimeWindowIntent {
  readonly start: WeekTime;
  readonly end: WeekTime;
  /** Length on the local wall clock. */
  readonly minutes: number;
  /** Every reading we had to assume (e.g. "evening" as 18:00), shown to the traveler. */
  readonly assumptions: readonly string[];
}

export interface BudgetFirstIntent {
  /** The amount as stated (before any per-person split). */
  readonly amountMinor: number;
  readonly currency: string;
  readonly scope: 'each' | 'total' | 'unstated';
  /** The words that make this a budget-first request. */
  readonly cue: string;
}

const CITIES = [
  'Delhi',
  'New Delhi',
  'Mumbai',
  'Bengaluru',
  'Bangalore',
  'Chennai',
  'Kolkata',
  'Hyderabad',
  'Pune',
  'Ahmedabad',
  'Jaipur',
  'Lucknow',
  'Chandigarh',
  'Agra',
  'Dehradun',
  'Varanasi',
  'Bhopal',
  'Indore',
  'Kochi',
  'Goa',
  'Udaipur',
  'Amritsar',
  'Gurgaon',
  'Gurugram',
  'Noida',
];
const DESTINATIONS = [
  'Rishikesh',
  'Mussoorie',
  'Kasol',
  'Manali',
  'Shimla',
  'Nainital',
  'Jaipur',
  'Udaipur',
  'Goa',
  'Varanasi',
  'Agra',
  'Leh',
  'Darjeeling',
  'Munnar',
  'Coorg',
  'Pondicherry',
  'Hampi',
  'Kochi',
  'Alleppey',
  'Ooty',
  'Mysuru',
  'Gangtok',
  'Dharamshala',
  'Amritsar',
  'Jodhpur',
  'Jaisalmer',
  'Pushkar',
  'Khajuraho',
  'Mumbai',
  'Bengaluru',
  'Hyderabad',
  'Kolkata',
  'Chennai',
  'Mahabaleshwar',
];
/** Other names travelers use, mapped to the catalog name. */
const DESTINATION_ALIASES: Record<string, string> = {
  cochin: 'Kochi',
  alappuzha: 'Alleppey',
  udhagamandalam: 'Ooty',
  mysore: 'Mysuru',
  puducherry: 'Pondicherry',
  'mcleod ganj': 'Dharamshala',
  bombay: 'Mumbai',
  bangalore: 'Bengaluru',
  calcutta: 'Kolkata',
  madras: 'Chennai',
  madikeri: 'Coorg',
};
const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  a: 1,
  an: 1,
  single: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const INTERESTS: Record<string, string[]> = {
  mountains: ['mountain', 'hills', 'himalaya', 'hill station', 'snow'],
  adventure: ['adventure', 'rafting', 'trek', 'paragliding', 'hike', 'hiking', 'bungee'],
  food: ['food', 'street food', 'cafe', 'cafés', 'cuisine', 'eat'],
  peaceful: ['peaceful', 'quiet', 'calm', 'relax', 'offbeat'],
  beach: ['beach', 'sea', 'coast'],
  culture: ['heritage', 'history', 'museum', 'fort', 'temple', 'culture'],
  nightlife: ['nightlife', 'party', 'clubs'],
  shopping: ['shopping', 'bazaar', 'market'],
};

const num = (s: string): number | null => {
  const t = s.toLowerCase();
  if (/^\d+$/.test(t)) return Number(t);
  return NUMBER_WORDS[t] ?? null;
};

const DAY_RE = '(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)';
const CLOCK_RE =
  '(?:\\d{1,2}(?::[0-5]\\d)?\\s*(?:am|pm|a\\.m\\.|p\\.m\\.)|(?:[01]?\\d|2[0-3]):[0-5]\\d|noon|midnight)';
const PART_RE = '(?:early morning|morning|afternoon|evening|night)';
const SLOT_RE = `(?:${CLOCK_RE}\\s+(?:on\\s+)?)?${DAY_RE}(?:\\s+(?:at\\s+|from\\s+)?(?:${CLOCK_RE}|${PART_RE}))?`;
const COUNT_RE = '(\\d+|one|two|three|four|five|six|seven|eight|nine|ten|a|an)';
const PART_CLOCK: Record<string, number> = {
  'early morning': 6 * 60,
  morning: 9 * 60,
  afternoon: 14 * 60,
  evening: 18 * 60,
  night: 21 * 60,
};
const DAY_MIN = 24 * 60;
const MAX_WINDOW_MIN = 14 * DAY_MIN;

const hhmm = (min: number) =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** One end of a window: weekday plus minutes after that day's local midnight (1440 = end of day). */
function readSlot(
  slot: string,
  role: 'start' | 'end',
): { day: number; min: number; note?: string } | null {
  const lower = slot.toLowerCase();
  const dayName = new RegExp(DAY_RE).exec(lower)?.[0] as Weekday | undefined;
  if (!dayName) return null;
  const day = WEEKDAYS.indexOf(dayName);
  const Day = capital(dayName);
  const clock = new RegExp(CLOCK_RE).exec(lower)?.[0].replace(/[\s.]/g, '');
  if (clock === 'noon') return { day, min: 12 * 60 };
  if (clock === 'midnight')
    return role === 'end'
      ? { day, min: DAY_MIN, note: `“${Day} midnight” read as the end of ${Day}` }
      : { day, min: 0, note: `“${Day} midnight” read as the start of ${Day}` };
  if (clock) {
    const m = /^(\d{1,2})(?::(\d{2}))?(am|pm)?$/.exec(clock);
    if (!m) return null;
    let h = Number(m[1]);
    if (m[3]) {
      if (h < 1 || h > 12) return null;
      h = (h % 12) + (m[3] === 'pm' ? 12 : 0);
    }
    if (h > 23) return null;
    return { day, min: h * 60 + Number(m[2] ?? 0) };
  }
  const part = new RegExp(PART_RE).exec(lower)?.[0];
  if (part) {
    const min = PART_CLOCK[part]!;
    return { day, min, note: `“${Day} ${part}” read as ${hhmm(min)}` };
  }
  return role === 'start'
    ? { day, min: 0, note: `No time given for ${Day}: read as from the start of the day` }
    : { day, min: DAY_MIN, note: `No time given for ${Day}: read as until the end of the day` };
}

function windowOf(
  start: { day: number; min: number },
  minutes: number,
  assumptions: string[],
): TimeWindowIntent | null {
  if (minutes <= 0 || minutes > MAX_WINDOW_MIN) return null;
  const abs = start.day * DAY_MIN + start.min + minutes;
  return {
    start: { weekday: WEEKDAYS[start.day]!, time: hhmm(start.min) },
    end: { weekday: WEEKDAYS[Math.floor(abs / DAY_MIN) % 7]!, time: hhmm(abs % DAY_MIN) },
    minutes,
    assumptions,
  };
}

/** Deterministic reading of a fixed available-time window. Weekdays only: we never pick a date. */
function parseTimeWindow(text: string): { window: TimeWindowIntent; span: string } | null {
  const range = new RegExp(
    `\\b(?:from\\s+)?(${SLOT_RE})\\s*(?:to|until|till|through|thru|-|–|—)\\s*(${SLOT_RE})(?![a-z])`,
    'i',
  ).exec(text);
  if (range) {
    const s = readSlot(range[1]!, 'start');
    const e = readSlot(range[2]!, 'end');
    if (s && e) {
      let minutes = ((e.day - s.day + 7) % 7) * DAY_MIN + e.min - s.min;
      if (minutes <= 0) minutes += 7 * DAY_MIN;
      const notes = [s.note, e.note].filter((x): x is string => !!x);
      const w = windowOf(s, minutes, notes);
      if (w) return { window: w, span: range[0].trim() };
    }
  }
  const lengthFirst = new RegExp(
    `\\b${COUNT_RE}\\s+(days?|hours?|hrs?)\\s+(?:starting\\s+(?:from\\s+|on\\s+)?|from\\s+|after\\s+)(${SLOT_RE})(?![a-z])`,
    'i',
  ).exec(text);
  const slotFirst = lengthFirst
    ? null
    : new RegExp(`\\b(${SLOT_RE})\\s+for\\s+${COUNT_RE}\\s+(days?|hours?|hrs?)\\b`, 'i').exec(text);
  const hit = lengthFirst
    ? { n: lengthFirst[1]!, unit: lengthFirst[2]!, slot: lengthFirst[3]!, span: lengthFirst[0] }
    : slotFirst
      ? { n: slotFirst[2]!, unit: slotFirst[3]!, slot: slotFirst[1]!, span: slotFirst[0] }
      : null;
  if (!hit) return null;
  const n = num(hit.n);
  const s = readSlot(hit.slot, 'start');
  if (!n || !s) return null;
  const days = /^d/i.test(hit.unit);
  const notes = [s.note].filter((x): x is string => !!x);
  if (days) notes.push(`“${hit.n} ${hit.unit}” read as ${n * 24} hours`);
  const w = windowOf(s, days ? n * DAY_MIN : n * 60, notes);
  return w ? { window: w, span: hit.span.trim() } : null;
}

export function interpretPrompt(prompt: string): Interpretation {
  const text = prompt.replace(/\s+/g, ' ').trim().slice(0, 2000);
  const lower = text.toLowerCase();
  const used: string[] = [];
  const mark = (s: string) => {
    used.push(s);
    return s;
  };

  let partySize: Extracted<number> | undefined;
  const party =
    /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:college\s+|close\s+|old\s+)?(friends|people|of us|travell?ers|adults|students|colleagues)\b/i.exec(
      text,
    );
  if (party)
    partySize = { value: num(party[1]!)!, span: mark(party[0]), confidence: 'high', kind: 'hard' };
  else if (/\b(solo|alone|by myself|just me)\b/i.test(text))
    partySize = { value: 1, span: mark(RegExp.lastMatch), confidence: 'high', kind: 'hard' };
  else if (/\b(couple|my partner and i|the two of us)\b/i.test(text))
    partySize = { value: 2, span: mark(RegExp.lastMatch), confidence: 'medium', kind: 'hard' };

  const origins: Extracted<OriginGroup>[] = [];
  const cityAlt = CITIES.map((c) => c.replace(' ', '\\s+')).join('|');
  const groupRe = new RegExp(
    `\\b(\\d+|one|two|three|four|five|six|seven|eight|nine|ten)\\s+(?:of us\\s+|people\\s+|friends\\s+)?(?:start|starts|are|is|live|lives|leave|leaves|from|coming from|based)?\\s*(?:in|from|at)\\s+(${cityAlt})\\b`,
    'gi',
  );
  for (const m of text.matchAll(groupRe)) {
    origins.push({
      value: { city: normaliseCity(m[2]!), count: num(m[1]!) ?? 1 },
      span: mark(m[0]),
      confidence: 'high',
      kind: 'hard',
    });
  }
  if (origins.length === 0) {
    const from = new RegExp(
      `\\b(?:from|leaving|starting in|start in|based in|live in)\\s+(${cityAlt})\\b`,
      'i',
    ).exec(text);
    if (from)
      origins.push({
        value: { city: normaliseCity(from[1]!), count: partySize?.value ?? 1 },
        span: mark(from[0]),
        confidence: 'medium',
        kind: 'hard',
      });
  }

  let budgetPerPerson: Interpretation['budgetPerPerson'];
  const budget =
    /(?:₹|rs\.?|inr|rupees)\s?(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|lakh)?\s*(each|per person|pp|per head|apiece|total)?|(\d[\d,]*)\s*(k|thousand)?\s*(?:rupees|rs|inr)\s*(each|per person|total)?/i.exec(
      text,
    );
  if (budget) {
    const raw = Number((budget[1] ?? budget[4] ?? '0').replace(/,/g, ''));
    const unit = (budget[2] ?? budget[5] ?? '').toLowerCase();
    const mult = unit === 'k' || unit === 'thousand' ? 1000 : unit === 'lakh' ? 100000 : 1;
    const scope = (budget[3] ?? budget[6] ?? '').toLowerCase();
    let perPerson = raw * mult;
    let confidence: 'high' | 'medium' = scope && scope !== 'total' ? 'high' : 'medium';
    if (scope === 'total' && partySize) {
      perPerson = Math.floor(perPerson / partySize.value);
      confidence = 'medium';
    }
    if (/\bwe have\b/i.test(text) && /each/i.test(budget[0])) confidence = 'high';
    budgetPerPerson = {
      value: { amountMinor: Math.round(perPerson * 100), currency: 'INR' },
      span: mark(budget[0]),
      confidence,
      kind: 'hard',
    };
  }

  let durationDays: Extracted<number> | undefined;
  const dur =
    /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)[\s-](days?|nights?|day weekend)\b/i.exec(
      text,
    );
  if (dur)
    durationDays = {
      value: num(dur[1]!)! + (/night/i.test(dur[2]!) ? 1 : 0),
      span: mark(dur[0]),
      confidence: 'high',
      kind: 'hard',
    };
  else if (/\b(long weekend)\b/i.test(text))
    durationDays = {
      value: 3,
      span: mark('long weekend'),
      confidence: 'medium',
      kind: 'assumption',
    };
  else if (/\bweekend\b/i.test(text))
    durationDays = { value: 2, span: mark('weekend'), confidence: 'medium', kind: 'assumption' };

  let timeWindow: Extracted<TimeWindowIntent> | undefined;
  const win = parseTimeWindow(text);
  if (win)
    timeWindow = {
      value: win.window,
      span: mark(win.span),
      confidence: win.window.assumptions.length ? 'medium' : 'high',
      kind: 'hard',
    };

  let month: Extracted<string> | undefined;
  const mi = MONTHS.findIndex((mo) =>
    new RegExp(`\\b${mo}\\b|\\b${mo.slice(0, 3)}\\b`, 'i').test(lower),
  );
  if (mi >= 0)
    month = { value: MONTHS[mi]!, span: mark(MONTHS[mi]!), confidence: 'high', kind: 'hard' };

  let destination: Extracted<string> | undefined;
  const dest = new RegExp(
    `\\b(?:to|in|visit|visiting|go to|trip to)\\s+(${[...DESTINATIONS, ...Object.keys(DESTINATION_ALIASES)].join('|')})\\b`,
    'i',
  ).exec(text);
  if (dest && !origins.some((o) => o.value.city.toLowerCase() === dest[1]!.toLowerCase()))
    destination = {
      value:
        DESTINATION_ALIASES[dest[1]!.toLowerCase()] ??
        DESTINATIONS.find((d) => d.toLowerCase() === dest[1]!.toLowerCase()) ??
        dest[1]!,
      span: mark(dest[0]),
      confidence: 'high',
      kind: 'soft',
    };

  let budgetFirst: Extracted<BudgetFirstIntent> | undefined;
  if (budget && budgetPerPerson && !destination) {
    const cue =
      /\b(?:where (?:can|could|should|shall|do|would) (?:we|i)(?: \w+)? go|where to go|which (?:places?|destinations?)|what (?:places|destinations))\b/i.exec(
        text,
      )?.[0] ??
      /\b(?:only |just )?(?:have|got|budget(?: is| of)?|under|within|up to|max(?:imum)?|no more than)\s+(?:of\s+)?$/i
        .exec(text.slice(0, budget.index))?.[0]
        ?.trim() ??
      /\b(?:suggest(?:ions)?|recommend(?:ations)?|options|anywhere|somewhere)\b/i.exec(text)?.[0];
    if (cue) {
      const raw = Number((budget[1] ?? budget[4] ?? '0').replace(/,/g, ''));
      const unit = (budget[2] ?? budget[5] ?? '').toLowerCase();
      const mult = unit === 'k' || unit === 'thousand' ? 1000 : unit === 'lakh' ? 100000 : 1;
      const scope = (budget[3] ?? budget[6] ?? '').toLowerCase();
      budgetFirst = {
        value: {
          amountMinor: Math.round(raw * mult * 100),
          currency: 'INR',
          scope: scope === 'total' ? 'total' : scope ? 'each' : 'unstated',
          cue,
        },
        span: budgetPerPerson.span,
        confidence: budgetPerPerson.confidence,
        kind: 'hard',
      };
      if (/^where|^which|^what/i.test(cue)) mark(cue);
    }
  }

  let surprise: Extracted<true> | undefined;
  const surpriseHit =
    /\b(?:surprise (?:me|us)|pick (?:one |something |a place )?for (?:me|us)|somewhere random|random destination|anywhere is fine)\b/i.exec(
      text,
    );
  if (surpriseHit)
    surprise = { value: true, span: mark(surpriseHit[0]), confidence: 'high', kind: 'soft' };

  const interests: Extracted<string>[] = [];
  for (const [key, words] of Object.entries(INTERESTS)) {
    const w = words.find((x) => lower.includes(x));
    if (w) interests.push({ value: key, span: mark(w), confidence: 'high', kind: 'soft' });
  }

  const constraints: Extracted<{ type: string; detail: string }>[] = [];
  const back =
    /\b(?:back|home|return(?:ed)?)\s+(?:by|before|for)\s+([a-z]+day)(?:\s+(morning|afternoon|evening|night))?(?:\s+[a-z]+)?/i.exec(
      text,
    );
  if (back)
    constraints.push({
      value: { type: 'return_deadline', detail: `${back[1]}${back[2] ? ` ${back[2]}` : ''}` },
      span: mark(back[0]),
      confidence: 'medium',
      kind: 'hard',
    });
  const avoid =
    /\b(?:one|a|some)\s+(?:person|friend|of us)\s+(?:wants|prefers|needs)\s+to\s+avoid\s+(overnight\s+)?(buses|bus|trains|flights|driving)\b/i.exec(
      text,
    ) ?? /\bavoid\s+(overnight\s+)?(buses|bus|trains|flights)\b/i.exec(text);
  if (avoid)
    constraints.push({
      value: {
        type: 'avoid_mode',
        detail: `${avoid[1] ? 'overnight ' : ''}${avoid[2]!.replace(/es$|s$/, '')}`,
      },
      span: mark(avoid[0]),
      confidence: 'high',
      kind: 'soft',
    });
  if (/\b(wheelchair|step-free|mobility|knee|can't walk|cannot walk)\b/i.test(text))
    constraints.push({
      value: { type: 'accessibility', detail: RegExp.lastMatch },
      span: mark(RegExp.lastMatch),
      confidence: 'medium',
      kind: 'hard',
    });
  if (/\b(vegetarian|vegan|jain|halal)\b/i.test(text))
    constraints.push({
      value: { type: 'dietary', detail: RegExp.lastMatch.toLowerCase() },
      span: mark(RegExp.lastMatch),
      confidence: 'high',
      kind: 'soft',
    });

  const questions: Interpretation['questions'][number][] = [];
  if (month && !/\b20\d{2}\b/.test(text))
    questions.push({
      id: 'year',
      question: `Which ${capital(month.value)} — this year or next?`,
      why: 'Fares, schedules and weather depend on the exact dates.',
    });
  if (!/\b\d{1,2}(st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(text))
    questions.push(
      timeWindow
        ? {
            id: 'dates',
            question: `Which ${capital(timeWindow.value.start.weekday)} do you mean?`,
            why: 'We read the days and times you gave but never guess the calendar date; it decides which trains run.',
          }
        : {
            id: 'dates',
            question: 'What are the exact departure and return windows?',
            why: 'We never guess dates; each traveler’s window decides which options exist.',
          },
    );
  if (timeWindow?.value.assumptions.some((a) => a.startsWith('No time given')))
    questions.push({
      id: 'window_times',
      question: 'What time are you free from, and when must you be back?',
      why: 'Without times we assume whole days, which can admit journeys you cannot take.',
    });
  if (budgetFirst?.value.scope === 'total' && !partySize)
    questions.push({
      id: 'budget_party',
      question: 'How many people share that total?',
      why: 'We compare a per-person share with each fare; until you say, the total counts as one person’s.',
    });
  if (constraints.some((c) => c.value.type === 'return_deadline'))
    questions.push({
      id: 'deadline',
      question: 'What time must everyone be back, and where?',
      why: '“Monday morning” could mean 06:00 or 10:00 — it changes which return trains work.',
    });
  if (budgetPerPerson)
    questions.push({
      id: 'budget_scope',
      question: 'Does the budget include travel to and from the destination?',
      why: 'An inclusive ceiling removes more options than a stay-only budget.',
      options: ['Everything (door to door)', 'Stay, food and activities only'],
    });
  if (constraints.some((c) => c.value.type === 'avoid_mode'))
    questions.push({
      id: 'avoid_hard',
      question: 'Is avoiding overnight buses a hard rule or a preference?',
      why: 'A hard rule can remove destinations that are only reachable overnight by road.',
      options: ['Hard rule', 'Preference'],
    });
  if (origins.length === 0)
    questions.push({
      id: 'origins',
      question: 'Where is everyone starting from?',
      why: 'Door-to-door times and costs come from each origin.',
    });
  if (!budgetPerPerson)
    questions.push({
      id: 'budget',
      question: 'What is the most each person can spend?',
      why: 'Budgets are private; each person can enter theirs later.',
    });

  let unparsed = text;
  // Longest spans first, so a span that contains a shorter one (a window containing "two days") is removed whole.
  for (const u of [...used].sort((a, b) => b.length - a.length))
    unparsed = unparsed.replace(new RegExp(u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' ');
  // Keep only leftovers that still carry words (not just punctuation and fillers).
  if (
    !/[a-z]{4,}.*[a-z]{4,}/i.test(
      unparsed.replace(
        /\b(want|have|must|somewhere|good|everyone|and|the|for|with|we|in|to|a)\b/gi,
        '',
      ),
    )
  )
    unparsed = '';
  return {
    partySize,
    origins,
    budgetPerPerson,
    durationDays,
    month,
    destination,
    interests,
    constraints,
    ...(budgetFirst ? { budgetFirst } : {}),
    ...(timeWindow ? { timeWindow } : {}),
    ...(surprise ? { surprise } : {}),
    questions,
    unparsed: unparsed.replace(/\s+/g, ' ').trim(),
  };
}

function normaliseCity(c: string): string {
  const x = c.replace(/\s+/g, ' ');
  if (/^new delhi$/i.test(x)) return 'Delhi';
  if (/^bangalore$/i.test(x)) return 'Bengaluru';
  if (/^gurgaon$/i.test(x)) return 'Gurugram';
  return x.charAt(0).toUpperCase() + x.slice(1).toLowerCase();
}

function capital(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** What a language model may propose. Deliberately has no money, fare or date fields. */
export interface ModelProposal {
  readonly partySize?: { value: number; span: string } | null;
  readonly origins?: readonly { city: string; count: number; span: string }[];
  readonly durationDays?: { value: number; span: string } | null;
  readonly month?: { value: string; span: string } | null;
  readonly destination?: { value: string; span: string } | null;
  readonly interests?: readonly { value: string; span: string }[];
  readonly constraints?: readonly { type: string; detail: string; span: string }[];
}

export interface MergeOutcome {
  readonly interpretation: Interpretation;
  readonly accepted: readonly string[];
  readonly rejected: readonly { field: string; reason: string }[];
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Merge a model's proposal into the deterministic interpretation. Deterministic values always win.
 * A model value is accepted only when it quotes a span that literally occurs in the prompt and the
 * parser found nothing for that field; accepted values are marked `origin: 'model'`, low confidence
 * and `assumption`, so the traveler must confirm them. Budgets, fares and dates are never accepted
 * from a model (the proposal type has no such fields).
 */
export function mergeModelInterpretation(
  prompt: string,
  base: Interpretation,
  proposal: ModelProposal,
): MergeOutcome {
  const text = clean(prompt);
  const accepted: string[] = [];
  const rejected: { field: string; reason: string }[] = [];
  const quoted = (field: string, span: string | undefined) => {
    const s = clean(span ?? '');
    if (s.length < 3 || !text.includes(s)) {
      rejected.push({ field, reason: 'not quoted from your request' });
      return false;
    }
    return true;
  };
  const asModel = <T>(value: T, span: string): Extracted<T> => ({
    value,
    span: span.trim(),
    confidence: 'low',
    kind: 'assumption',
    origin: 'model',
  });
  const single = <T>(
    field: string,
    current: Extracted<T> | undefined,
    p: { value: T; span: string } | null | undefined,
    valid: (v: T) => boolean,
  ): Extracted<T> | undefined => {
    if (!p) return current;
    if (current) {
      if (JSON.stringify(current.value) !== JSON.stringify(p.value))
        rejected.push({ field, reason: 'the parser already read this from your text' });
      return current;
    }
    if (!valid(p.value)) {
      rejected.push({ field, reason: 'value out of range' });
      return current;
    }
    if (!quoted(field, p.span)) return current;
    accepted.push(field);
    return asModel(p.value, p.span);
  };

  const partySize = single(
    'partySize',
    base.partySize,
    proposal.partySize,
    (v) => Number.isInteger(v) && v >= 1 && v <= 50,
  );
  const durationDays = single(
    'durationDays',
    base.durationDays,
    proposal.durationDays,
    (v) => Number.isInteger(v) && v >= 1 && v <= 60,
  );
  const month = single('month', base.month, proposal.month, (v) =>
    MONTHS.includes(String(v).toLowerCase()),
  );
  const destination = single(
    'destination',
    base.destination,
    proposal.destination,
    (v) => typeof v === 'string' && v.length > 1 && v.length <= 60,
  );

  const origins = [...base.origins];
  if (proposal.origins?.length) {
    if (origins.length)
      rejected.push({ field: 'origins', reason: 'the parser already read this from your text' });
    else
      for (const o of proposal.origins) {
        if (!Number.isInteger(o.count) || o.count < 1 || o.count > 50) {
          rejected.push({ field: 'origins', reason: 'value out of range' });
          continue;
        }
        if (!quoted('origins', o.span)) continue;
        origins.push(asModel({ city: o.city.trim().slice(0, 60), count: o.count }, o.span));
        accepted.push('origins');
      }
  }

  const interests = [...base.interests];
  for (const i of proposal.interests ?? []) {
    const v = i.value.trim().toLowerCase().slice(0, 40);
    if (!v || interests.some((x) => x.value === v)) continue;
    if (!quoted('interests', i.span)) continue;
    interests.push(asModel(v, i.span));
    accepted.push('interests');
  }

  const constraints = [...base.constraints];
  for (const c of proposal.constraints ?? []) {
    const type = c.type
      .trim()
      .toLowerCase()
      .replace(/[^a-z_]/g, '_')
      .slice(0, 40);
    if (!type || constraints.some((x) => x.value.type === type)) continue;
    if (!quoted('constraints', c.span)) continue;
    constraints.push(asModel({ type, detail: c.detail.trim().slice(0, 200) }, c.span));
    accepted.push('constraints');
  }

  return {
    interpretation: {
      ...base,
      partySize,
      durationDays,
      month,
      destination,
      origins,
      interests,
      constraints,
      questions: base.questions.filter((q) => !(q.id === 'origins' && origins.length > 0)),
    },
    accepted: [...new Set(accepted)],
    rejected,
  };
}

// -------------------------------------------------------------------------------------------
// Discovery modes (F01): reverse budgeting, fixed available time and surprise. They read the
// feasibility computed by `rankDestinations` and only ever add rules on top; nothing is relaxed.

export interface ResolvedWindow {
  readonly start: number;
  readonly end: number;
  readonly startDate: string;
  readonly endDate: string;
  readonly minutes: number;
}

/**
 * Place a weekday window on the first matching day on or after `anchorDate` (the week the data
 * covers). The caller states which week that is; this never consults the clock.
 */
export function resolveTimeWindow(
  w: TimeWindowIntent,
  anchorDate: string,
  zone: string,
): ResolvedWindow {
  const anchorDay = toLocal(
    toInstant({ date: anchorDate, time: '12:00', zone }, 'compatible'),
    zone,
  ).weekday;
  const want = WEEKDAYS.indexOf(w.start.weekday) + 1;
  const startDate = addDays(anchorDate, (want - anchorDay + 7) % 7);
  const [h, m] = w.start.time.split(':').map(Number) as [number, number];
  const endAbs = h * 60 + m + w.minutes;
  const endDate = addDays(startDate, Math.floor(endAbs / DAY_MIN));
  const start = toInstant({ date: startDate, time: w.start.time, zone }, 'compatible');
  const end = toInstant({ date: endDate, time: hhmm(endAbs % DAY_MIN), zone }, 'compatible');
  return { start, end, startDate, endDate, minutes: Math.round((end - start) / MINUTE) };
}

export type BudgetFit = 'fits' | 'over' | 'unknown';

export interface DiscoveryRules {
  readonly zone: string;
  /** The travelers exactly as ranked (after any window, deadline or overnight answers). */
  readonly travelers: readonly GroupTraveler[];
  readonly budgetPerPersonMinor?: number | null;
  readonly budgetCovers?: 'door_to_door' | 'local_only';
  readonly currency?: string;
  readonly window?: ResolvedWindow | null;
}

export interface CandidateAssessment {
  readonly candidateId: string;
  readonly name: string;
  readonly feasible: boolean;
  /** Feasible and, when a budget is set, confirmed within it. Unknown costs never pass. */
  readonly passes: boolean;
  /** 1-based position among candidates that pass, in ranking order. */
  readonly position: number | null;
  readonly budget: BudgetFit | null;
  /** Highest per-person total of known costs (door to door); a lower bound when `missing` is non-empty. */
  readonly knownMaxPerPersonMinor: number | null;
  readonly knownGroupMinor: number | null;
  readonly overByMinor: number | null;
  /** Costs that are not in the data for the chosen journeys. */
  readonly missing: readonly string[];
  /** Time together at the destination after the shared local transfer (from the ranking). */
  readonly usableMin: number | null;
  /** Longest round-trip time on the move for any traveler. */
  readonly travelMin: number | null;
  readonly windowMin: number | null;
  readonly stay: { readonly startDate: string; readonly days: number } | null;
  readonly blockers: readonly string[];
  readonly budgetNote: string | null;
  readonly windowNote: string | null;
  /** The smallest listed change that would make it work, checked with the same rules. */
  readonly fix: string | null;
}

export interface DiscoveryAssessment {
  readonly assessments: readonly CandidateAssessment[];
  /** Display order: passes, then can't-confirm, then over budget, then infeasible. */
  readonly order: readonly string[];
  /** The rules every passing candidate (and every surprise) satisfies. */
  readonly rules: readonly string[];
}

const firstLeg = (o: JourneyOption) => o.legs[0]!;
const listOf = (xs: readonly string[]) =>
  xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
const lastLeg = (o: JourneyOption) => o.legs[o.legs.length - 1]!;

export function assessDiscovery(
  ranked: readonly RankedDestination[],
  candidates: readonly DestinationCandidate[],
  rules: DiscoveryRules,
): DiscoveryAssessment {
  const currency = rules.currency ?? 'INR';
  const money = (amountMinor: number) =>
    formatMoney({ amountMinor, currency }, 'en-IN', { compact: true });
  const when = (t: number) => formatDayClock(t, rules.zone);
  const budget = rules.budgetPerPersonMinor ?? null;
  const localOnly = rules.budgetCovers === 'local_only';
  const ceiling = budget === null ? '' : `${money(budget)} each`;
  const byId = new Map(candidates.map((c) => [c.id, c]));

  const draft = ranked.map((r): Omit<CandidateAssessment, 'position'> => {
    const c = byId.get(r.candidateId)!;
    const windowMin = rules.window ? rules.window.minutes : null;
    if (!r.feasible)
      return {
        candidateId: r.candidateId,
        name: r.name,
        feasible: false,
        passes: false,
        budget: null,
        knownMaxPerPersonMinor: null,
        knownGroupMinor: null,
        overByMinor: null,
        missing: [],
        usableMin: null,
        travelMin: null,
        windowMin,
        stay: null,
        blockers: r.blockers.map((b) => b.reason),
        budgetNote: null,
        windowNote: null,
        fix: fixFor(r, c, rules, when),
      };
    const option = (id: string) => c.options.find((o) => o.id === id)!;
    const missing = new Set<string>();
    const per = r.choices.map((ch) => {
      const legs = [...option(ch.outId).legs, ...option(ch.backId).legs];
      let transport = 0;
      for (const l of legs) {
        if (l.costMinor === null) missing.add(`${l.mode} fare ${l.fromName} → ${l.toName}`);
        else transport += l.costMinor;
      }
      const local = c.localCostPerPersonMinor;
      if (local === null) missing.add('stay, food and activities');
      const transportKnown = legs.every((l) => l.costMinor !== null);
      const spend = (localOnly ? 0 : transport) + (local ?? 0);
      const spendComplete = local !== null && (localOnly || transportKnown);
      return { total: transport + (local ?? 0), spend, spendComplete };
    });
    const knownMax = Math.max(...per.map((p) => p.total));
    const maxSpend = Math.max(...per.map((p) => p.spend));
    let fit: BudgetFit | null = null;
    if (budget !== null)
      fit = per.some((p) => p.spend > budget)
        ? 'over'
        : per.every((p) => p.spendComplete)
          ? 'fits'
          : 'unknown';
    const spendMissing = localOnly
      ? [...missing].filter((x) => x === 'stay, food and activities')
      : [...missing];
    const scopeText = localOnly ? 'for stay, food and activities' : 'door to door';
    const complete = per.every((p) => p.spendComplete);
    const budgetNote =
      fit === 'fits'
        ? `Fits ${ceiling}: ${money(maxSpend)} per person ${scopeText}`
        : fit === 'unknown'
          ? `Can’t confirm it fits ${ceiling}; not in the data: ${listOf(spendMissing)}${maxSpend > 0 ? ` (known part ${money(maxSpend)} per person)` : ''}`
          : fit === 'over'
            ? complete
              ? `Over ${ceiling} by ${money(maxSpend - budget!)} (${money(maxSpend)} per person ${scopeText})`
              : `Known costs alone (${money(maxSpend)} per person) are over ${ceiling}`
            : null;
    const fix =
      fit === 'over'
        ? complete
          ? `Fits with a budget of ${money(maxSpend)} each`
          : `Needs more than ${money(maxSpend)} each even before the unknown costs`
        : fit === 'unknown'
          ? `Add your own quote${spendMissing.length > 1 ? 's' : ''} for the ${listOf(spendMissing)} to confirm`
          : null;
    const travelMin = Math.max(...r.choices.map((ch) => ch.transitMin));
    const firstIn = Math.min(...r.choices.map((ch) => ch.arrive));
    const lastOut = Math.max(...r.choices.map((ch) => ch.leave));
    const startDate = toLocal(firstIn, rules.zone).date;
    const endDate = toLocal(lastOut, rules.zone).date;
    return {
      candidateId: r.candidateId,
      name: r.name,
      feasible: true,
      passes: fit === null || fit === 'fits',
      budget: fit,
      knownMaxPerPersonMinor: knownMax,
      knownGroupMinor: per.reduce((a, p) => a + p.total, 0),
      overByMinor: fit === 'over' ? maxSpend - budget! : null,
      missing: [...missing],
      usableMin: r.sharedMin,
      travelMin,
      windowMin,
      stay: {
        startDate,
        days: Math.round((Date.parse(endDate) - Date.parse(startDate)) / 864e5) + 1,
      },
      blockers: [],
      budgetNote,
      windowNote:
        windowMin === null
          ? null
          : `${formatDuration(r.sharedMin)} at ${r.name} of your ${formatDuration(windowMin)} window; up to ${formatDuration(travelMin)} travelling`,
      fix,
    };
  });

  const tier = (a: (typeof draft)[number]) =>
    a.passes ? 0 : a.feasible && a.budget === 'unknown' ? 1 : a.feasible ? 2 : 3;
  const ordered = draft
    .map((a, i) => ({ a, i }))
    .sort((x, y) => tier(x.a) - tier(y.a) || x.i - y.i)
    .map((x) => x.a);
  let n = 0;
  const assessments = ordered.map((a) => ({ ...a, position: a.passes ? ++n : null }));

  const ruleList = [
    'Only journeys listed in the data (nothing inferred from distance)',
    rules.travelers.length === 1
      ? 'Your deadline and overnight limits'
      : 'Everyone’s deadlines and overnight limits',
  ];
  if (rules.window)
    ruleList.push(`Every journey within ${when(rules.window.start)} → ${when(rules.window.end)}`);
  if (budget !== null)
    ruleList.push(
      `Known costs within ${ceiling} (${localOnly ? 'stay, food and activities' : 'door to door'}); unknown costs cannot pass`,
    );
  return { assessments, order: assessments.map((a) => a.candidateId), rules: ruleList };
}

/** Find the smallest listed change to the travelers' limits that the same ranking accepts. */
function fixFor(
  r: RankedDestination,
  c: DestinationCandidate,
  rules: DiscoveryRules,
  when: (t: number) => string,
): string | null {
  const codes = new Set(r.blockers.map((b) => b.code));
  const solo = rules.travelers.length === 1;
  const who = solo ? 'you' : 'everyone';
  if (codes.has('no_route')) {
    const names = r.blockers.filter((b) => b.code === 'no_route').map((b) => b.travelerId);
    const people = rules.travelers.filter((t) => names.includes(t.id)).map((t) => t.name);
    return `No listed journeys for ${people.join(', ')}; plan it yourself with your own quotes`;
  }
  const works = (travelers: readonly GroupTraveler[]) =>
    rankDestinations(
      { travelers, interests: [], objective: 'most_shared_time', zone: rules.zone },
      [c],
    )[0]!.feasible;
  const mine = (o: JourneyOption) => rules.travelers.some((t) => t.id === o.travelerId);
  const latestFree = Math.max(...rules.travelers.map((t) => t.earliestDepart));
  const earliestBack = Math.min(...rules.travelers.map((t) => t.returnDeadline));
  const backBy = [
    ...new Set(
      c.options
        .filter((o) => mine(o) && o.direction === 'back')
        .map((o) => lastLeg(o).arrive)
        .filter((t) => t > earliestBack),
    ),
  ].sort((a, b) => a - b);
  const freeFrom = [
    ...new Set(
      c.options
        .filter((o) => mine(o) && o.direction === 'out')
        .map((o) => firstLeg(o).depart)
        .filter((t) => t < latestFree),
    ),
  ].sort((a, b) => b - a);
  const withLimits = (free: number | null, back: number | null) =>
    rules.travelers.map((t) => ({
      ...t,
      earliestDepart: free === null ? t.earliestDepart : Math.min(t.earliestDepart, free),
      returnDeadline: back === null ? t.returnDeadline : Math.max(t.returnDeadline, back),
    }));
  let tries = 0;
  for (const back of backBy) {
    if (++tries > 200) break;
    if (works(withLimits(null, back)))
      return `Works if ${who} can be back by ${when(back)} (the earliest listed return that fits)`;
  }
  for (const free of freeFrom) {
    if (++tries > 200) break;
    if (works(withLimits(free, null)))
      return `Works if ${who} ${solo ? 'are' : 'is'} free from ${when(free)} (the latest listed departure that fits)`;
  }
  for (const free of freeFrom)
    for (const back of backBy) {
      if (++tries > 400) break;
      if (works(withLimits(free, back)))
        return `Works if ${who} ${solo ? 'are' : 'is'} free from ${when(free)} and back by ${when(back)}`;
    }
  if (codes.has('overnight') && works(rules.travelers.map((t) => ({ ...t, avoidOvernight: [] }))))
    return 'Works only with overnight travel; answer “Preference” to the overnight question to allow it';
  return null;
}

export interface SurpriseOutcome {
  readonly seed: number;
  readonly pickId: string | null;
  /** Candidates the seed chooses from: exactly those that pass every rule, sorted by id. */
  readonly eligible: readonly string[];
  readonly excluded: readonly {
    readonly candidateId: string;
    readonly name: string;
    readonly reason: string;
    readonly fix: string | null;
  }[];
  readonly reason: string;
  /** The next seed that picks something different (or seed + 1 when only one passes). */
  readonly nextSeed: number;
}

const surpriseIndex = (seed: number, ids: readonly string[]) =>
  Number.parseInt(hash53(`surprise:${seed}:${ids.join('|')}`), 36) % ids.length;

/** A stable starting seed for a request, so the same words give the same first surprise. */
export function surpriseSeedFor(text: string): number {
  return (
    (Number.parseInt(hash53(text.trim().toLowerCase().replace(/\s+/g, ' ')), 36) % 9000) + 1000
  );
}

/**
 * Seeded, reproducible surprise. Chooses only among candidates that pass every rule in the
 * assessment, so it can never return an infeasible, over-budget or can't-confirm destination.
 */
export function pickSurprise(d: DiscoveryAssessment, seed: number): SurpriseOutcome {
  const eligible = d.assessments
    .filter((a) => a.passes)
    .map((a) => a.candidateId)
    .sort();
  const excluded = d.assessments
    .filter((a) => !a.passes)
    .map((a) => ({
      candidateId: a.candidateId,
      name: a.name,
      reason: a.feasible ? (a.budgetNote ?? 'Does not pass every rule') : a.blockers.join('; '),
      fix: a.fix,
    }));
  if (eligible.length === 0)
    return {
      seed,
      pickId: null,
      eligible,
      excluded,
      reason:
        'Nothing passes every rule, so there is nothing to pick from. Change one of the limits below and try again.',
      nextSeed: seed + 1,
    };
  const idx = surpriseIndex(seed, eligible);
  const pickId = eligible[idx]!;
  const name = d.assessments.find((a) => a.candidateId === pickId)!.name;
  let nextSeed = seed + 1;
  if (eligible.length > 1)
    for (let s = seed + 1; s <= seed + 500; s++)
      if (surpriseIndex(s, eligible) !== idx) {
        nextSeed = s;
        break;
      }
  const n = eligible.length;
  return {
    seed,
    pickId,
    eligible,
    excluded,
    reason:
      n === 1
        ? `Seed ${seed} picked ${name}, the only destination that passes every rule, so re-rolling cannot change it.`
        : `Seed ${seed} picked ${name} from ${n} destinations that pass every rule.`,
    nextSeed,
  };
}
