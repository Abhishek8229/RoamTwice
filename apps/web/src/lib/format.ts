import { formatDuration, formatMoney, toLocal } from '@roamtwice/domain';

export const inr = (minor: number, currency = 'INR') =>
  formatMoney({ amountMinor: Math.round(minor), currency }, 'en-IN', { compact: true });
export const inrDelta = (minor: number, currency = 'INR') =>
  minor === 0 ? '±₹0' : `${minor > 0 ? '+' : '−'}${inr(Math.abs(minor), currency)}`;
export const clock = (t: number, zone: string) => toLocal(t, zone).time;
export const dur = formatDuration;

export function dayClock(t: number, zone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: zone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(t));
}

export function dateLabel(t: number, zone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: zone,
    weekday: 'long',
    day: 'numeric',
    month: 'short',
  }).format(new Date(t));
}

export function relativeMinutes(min: number): string {
  if (min <= 0) return 'now';
  if (min < 60) return `in ${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `in ${h} h${m ? ` ${m} min` : ''}`;
}
