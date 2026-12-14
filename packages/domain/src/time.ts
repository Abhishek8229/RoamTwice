import { Temporal } from 'temporal-polyfill';

/** Absolute instants are epoch milliseconds (UTC). Local intent is kept alongside as date + time + IANA zone. */
export type EpochMs = number;
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

export interface LocalIntent {
  /** ISO calendar date, e.g. "2027-02-14" */
  readonly date: string;
  /** 24h wall-clock time, e.g. "18:30" */
  readonly time: string;
  /** IANA zone, e.g. "Asia/Kolkata" */
  readonly zone: string;
}

export type Disambiguation = 'reject' | 'earlier' | 'later' | 'compatible';

export class LocalTimeError extends Error {
  constructor(
    readonly kind: 'ambiguous' | 'nonexistent' | 'invalid',
    readonly intent: LocalIntent,
  ) {
    super(`Local time ${intent.date} ${intent.time} in ${intent.zone} is ${kind}`);
    this.name = 'LocalTimeError';
  }
}

function plainDateTime(intent: LocalIntent): Temporal.PlainDateTime {
  try {
    return Temporal.PlainDateTime.from(`${intent.date}T${intent.time}`);
  } catch {
    throw new LocalTimeError('invalid', intent);
  }
}

/** Classify a wall-clock time: exists once, twice (DST fall-back) or never (DST spring-forward). */
export function classifyLocalTime(intent: LocalIntent): 'ok' | 'ambiguous' | 'nonexistent' {
  const pdt = plainDateTime(intent);
  const zone = intent.zone;
  const earlier = pdt.toZonedDateTime(zone, { disambiguation: 'earlier' });
  const later = pdt.toZonedDateTime(zone, { disambiguation: 'later' });
  if (earlier.epochMilliseconds !== later.epochMilliseconds) {
    // Either two real instants (ambiguous) or a gap (nonexistent) — distinguish by round trip.
    const roundTrip = earlier.toPlainDateTime();
    return Temporal.PlainDateTime.compare(roundTrip, pdt) === 0 ? 'ambiguous' : 'nonexistent';
  }
  const roundTrip = earlier.toPlainDateTime();
  return Temporal.PlainDateTime.compare(roundTrip, pdt) === 0 ? 'ok' : 'nonexistent';
}

/** Resolve a local intent to an instant. Default 'reject' forces callers to resolve ambiguity explicitly. */
export function toInstant(intent: LocalIntent, disambiguation: Disambiguation = 'reject'): EpochMs {
  const pdt = plainDateTime(intent);
  if (disambiguation === 'reject') {
    const kind = classifyLocalTime(intent);
    if (kind !== 'ok') throw new LocalTimeError(kind, intent);
  }
  return pdt.toZonedDateTime(intent.zone, {
    disambiguation: disambiguation === 'reject' ? 'compatible' : disambiguation,
  }).epochMilliseconds;
}

export function toLocal(
  instant: EpochMs,
  zone: string,
): LocalIntent & { offset: string; weekday: number } {
  const zdt = Temporal.Instant.fromEpochMilliseconds(instant).toZonedDateTimeISO(zone);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: zdt.toPlainDate().toString(),
    time: `${pad(zdt.hour)}:${pad(zdt.minute)}`,
    zone,
    offset: zdt.offset,
    weekday: zdt.dayOfWeek,
  };
}

export function formatClock(instant: EpochMs, zone: string): string {
  return toLocal(instant, zone).time;
}

export function formatDayClock(instant: EpochMs, zone: string, locale = 'en-IN'): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: zone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(instant));
}

export function addMinutes(instant: EpochMs, minutes: number): EpochMs {
  return instant + minutes * MINUTE;
}

export function minutesBetween(a: EpochMs, b: EpochMs): number {
  return Math.round((b - a) / MINUTE);
}

/** Parse "HH:mm" (00:00–47:59 allowed so "25:30" means 01:30 next day for after-midnight closes). */
export function parseClock(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) throw new RangeError(`Invalid clock value ${hhmm}`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 47 || min > 59) throw new RangeError(`Invalid clock value ${hhmm}`);
  return h * 60 + min;
}

/** Add whole days to an ISO date. */
export function addDays(date: string, days: number): string {
  return Temporal.PlainDate.from(date).add({ days }).toString();
}

/** Resolve a local clock that may exceed 24:00 (e.g. a venue closing at 01:30 next day). */
export function clockToInstant(
  date: string,
  hhmm: string,
  zone: string,
  disambiguation: Disambiguation = 'compatible',
): EpochMs {
  const total = parseClock(hhmm);
  const dayOffset = Math.floor(total / (24 * 60));
  const rem = total % (24 * 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return toInstant(
    { date: addDays(date, dayOffset), time: `${pad(Math.floor(rem / 60))}:${pad(rem % 60)}`, zone },
    disambiguation,
  );
}

export function formatDuration(minutes: number): string {
  const sign = minutes < 0 ? '−' : '';
  const m = Math.abs(Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${sign}${r} min`;
  if (r === 0) return `${sign}${h} h`;
  return `${sign}${h} h ${r} min`;
}
