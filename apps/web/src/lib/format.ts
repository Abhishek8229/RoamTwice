import { formatDuration, formatMoney, toLocal } from '@roamtwice/domain';

export const inr = (minor: number, currency = 'INR') =>
  currency === 'INR'
    ? rupees(minor)
    : formatMoney({ amountMinor: Math.round(minor), currency }, 'en-IN', { compact: true });

/** ₹ with Indian digit grouping (12,34,567), whole rupees. */
function rupees(minor: number): string {
  const v = Math.round(Math.abs(minor) / 100);
  const s = String(v);
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${minor < 0 && v ? '-' : ''}₹${rest ? `${rest},` : ''}${last3}`;
}
export const inrDelta = (minor: number, currency = 'INR') =>
  minor === 0 ? '±₹0' : `${minor > 0 ? '+' : '−'}${inr(Math.abs(minor), currency)}`;
export const clock = (t: number, zone: string) => toLocal(t, zone).time;
export const dur = formatDuration;

// Dates and money are formatted by hand: server (Node) and browser ICU versions disagree on
// en-IN output (punctuation, "Sep" vs "Sept"), which broke hydration in Safari.
const WEEKDAY = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function dayClock(t: number, zone: string): string {
  const l = toLocal(t, zone);
  return `${WEEKDAY[l.weekday - 1]!.slice(0, 3)}, ${l.time}`;
}

export function dateLabel(t: number, zone: string): string {
  const l = toLocal(t, zone);
  const [, m, d] = l.date.split('-').map(Number);
  return `${WEEKDAY[l.weekday - 1]}, ${d} ${MONTH[m! - 1]}`;
}
export function relativeMinutes(min: number): string {
  if (min <= 0) return 'now';
  if (min < 60) return `in ${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `in ${h} h${m ? ` ${m} min` : ''}`;
}
