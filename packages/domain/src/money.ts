/**
 * Money is always an integer number of minor units (paise for INR) plus an ISO 4217 code.
 * Values are never added across currencies; conversion requires an explicit RateFact.
 */
export type CurrencyCode = string;

export interface Money {
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
}

export class CurrencyMismatchError extends Error {
  constructor(a: CurrencyCode, b: CurrencyCode) {
    super(`Cannot combine ${a} with ${b} without an explicit exchange-rate fact`);
    this.name = 'CurrencyMismatchError';
  }
}

const MINOR_DIGITS: Record<string, number> = { INR: 2, USD: 2, EUR: 2, JPY: 0, NPR: 2, THB: 2 };

export function minorDigits(currency: CurrencyCode): number {
  return MINOR_DIGITS[currency] ?? 2;
}

function assertMinor(amountMinor: number): void {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new RangeError(`Money must be a safe integer of minor units, received ${amountMinor}`);
  }
}

export function money(amountMinor: number, currency: CurrencyCode): Money {
  assertMinor(amountMinor);
  return { amountMinor, currency };
}

/** Convenience for fixtures: whole major units (e.g. rupees) to Money. */
export function major(amount: number, currency: CurrencyCode = 'INR'): Money {
  return money(Math.round(amount * 10 ** minorDigits(currency)), currency);
}

export function zero(currency: CurrencyCode): Money {
  return money(0, currency);
}

export function add(a: Money, b: Money): Money {
  if (a.currency !== b.currency) throw new CurrencyMismatchError(a.currency, b.currency);
  return money(a.amountMinor + b.amountMinor, a.currency);
}

export function sub(a: Money, b: Money): Money {
  if (a.currency !== b.currency) throw new CurrencyMismatchError(a.currency, b.currency);
  return money(a.amountMinor - b.amountMinor, a.currency);
}

export function sum(values: readonly Money[], currency: CurrencyCode): Money {
  return values.reduce((acc, v) => add(acc, v), zero(currency));
}

export function negate(a: Money): Money {
  return money(-a.amountMinor, a.currency);
}

export function multiply(a: Money, quantity: number): Money {
  if (!Number.isInteger(quantity)) throw new RangeError('Quantity must be an integer');
  return money(a.amountMinor * quantity, a.currency);
}

export function compare(a: Money, b: Money): number {
  if (a.currency !== b.currency) throw new CurrencyMismatchError(a.currency, b.currency);
  return a.amountMinor - b.amountMinor;
}

/**
 * Split an amount into integer shares whose sum is exactly the amount.
 * Remainder minor units are distributed one at a time following `remainderOrder`
 * (the documented order is: the order of the recipients as given, which callers
 * make stable by sorting recipient IDs). Weights default to equal.
 *
 * Example: ₹100.00 three ways => 3334, 3333, 3333.
 */
export function allocate(total: Money, weights: readonly number[]): Money[] {
  if (weights.length === 0) throw new RangeError('Cannot allocate to zero recipients');
  if (weights.some((w) => !Number.isFinite(w) || w < 0))
    throw new RangeError('Weights must be >= 0');
  const weightSum = weights.reduce((a, b) => a + b, 0);
  if (weightSum === 0) throw new RangeError('At least one weight must be positive');
  const sign = total.amountMinor < 0 ? -1 : 1;
  const abs = Math.abs(total.amountMinor);
  const raw = weights.map((w) => (abs * w) / weightSum);
  const floors = raw.map((r) => Math.floor(r));
  let remainder = abs - floors.reduce((a, b) => a + b, 0);
  // Largest fractional part first; ties broken by recipient order (stable).
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r), w: weights[i] ?? 0 }))
    .filter((x) => x.w > 0)
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  let k = 0;
  while (remainder > 0 && order.length > 0) {
    const target = order[k % order.length]!;
    floors[target.i] = floors[target.i]! + 1;
    remainder -= 1;
    k += 1;
  }
  return floors.map((f) => money(sign * f, total.currency));
}

export function allocateEqual(total: Money, recipients: number): Money[] {
  return allocate(
    total,
    Array.from({ length: recipients }, () => 1),
  );
}

export interface RateFact {
  readonly id: string;
  readonly from: CurrencyCode;
  readonly to: CurrencyCode;
  /** Rate expressed as a decimal string to avoid float drift in storage, e.g. "83.1234". */
  readonly rate: string;
  readonly retrievedAt: string;
  readonly source: string;
}

/** Convert using an explicit rate fact. Rounds half away from zero to the target minor unit. */
export function convert(value: Money, fact: RateFact | undefined, to: CurrencyCode): Money | null {
  if (value.currency === to) return value;
  if (!fact || fact.from !== value.currency || fact.to !== to) return null;
  const rate = Number(fact.rate);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const fromDigits = minorDigits(value.currency);
  const toDigits = minorDigits(to);
  const majorValue = value.amountMinor / 10 ** fromDigits;
  const converted = majorValue * rate * 10 ** toDigits;
  const rounded = Math.sign(converted) * Math.round(Math.abs(converted));
  return money(rounded, to);
}

export function formatMoney(
  value: Money,
  locale = 'en-IN',
  opts: { compact?: boolean } = {},
): string {
  const digits = minorDigits(value.currency);
  const majorValue = value.amountMinor / 10 ** digits;
  const fractional = value.amountMinor % 10 ** digits !== 0;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: value.currency,
    minimumFractionDigits: fractional && !opts.compact ? digits : 0,
    maximumFractionDigits: opts.compact ? 0 : digits,
  }).format(majorValue);
}

export function formatDelta(value: Money, locale = 'en-IN'): string {
  const s = formatMoney(money(Math.abs(value.amountMinor), value.currency), locale);
  if (value.amountMinor === 0) return `±${s}`;
  return value.amountMinor > 0 ? `+${s}` : `−${s}`;
}
