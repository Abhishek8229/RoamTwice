/**
 * Deterministic natural-language intake (model-free path, F01). Extracts structured
 * constraints with the source text span for each field, separates hard constraints from
 * preferences, and lists the questions that change feasibility. Never invents dates or fares.
 */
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
  readonly questions: readonly {
    id: string;
    question: string;
    why: string;
    options?: readonly string[];
  }[];
  readonly unparsed: string;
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
];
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

  let month: Extracted<string> | undefined;
  const mi = MONTHS.findIndex((mo) =>
    new RegExp(`\\b${mo}\\b|\\b${mo.slice(0, 3)}\\b`, 'i').test(lower),
  );
  if (mi >= 0)
    month = { value: MONTHS[mi]!, span: mark(MONTHS[mi]!), confidence: 'high', kind: 'hard' };

  let destination: Extracted<string> | undefined;
  const dest = new RegExp(
    `\\b(?:to|in|visit|visiting|go to|trip to)\\s+(${DESTINATIONS.join('|')})\\b`,
    'i',
  ).exec(text);
  if (dest && !origins.some((o) => o.value.city.toLowerCase() === dest[1]!.toLowerCase()))
    destination = { value: dest[1]!, span: mark(dest[0]), confidence: 'high', kind: 'soft' };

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
    questions.push({
      id: 'dates',
      question: 'What are the exact departure and return windows?',
      why: 'We never guess dates; each traveler’s window decides which options exist.',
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
  for (const u of used)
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
