/** Every fact shown to a traveler carries one of these labels. A scenario never upgrades a label. */
export const FACT_LABELS = [
  'confirmed',
  'user_supplied',
  'provider_reported',
  'estimated',
  'simulated',
  'unknown',
] as const;
export type FactLabel = (typeof FACT_LABELS)[number];

export interface Provenance {
  readonly label: FactLabel;
  /** Human-readable source, e.g. "RoamTwice sample fixture", "OSM-derived route (ODbL)". */
  readonly source: string;
  /** ISO instant when the value was retrieved or entered. */
  readonly retrievedAt?: string;
  /** ISO date or interval the value applies to. */
  readonly effective?: string;
  /** Who confirmed a reservation (for label=confirmed). */
  readonly confirmedBy?: string;
  readonly note?: string;
  /** Maximum age in hours before the value counts as stale. */
  readonly maxAgeHours?: number;
}

export const LABEL_TEXT: Record<FactLabel, string> = {
  confirmed: 'Confirmed',
  user_supplied: 'User supplied',
  provider_reported: 'Provider reported',
  estimated: 'Estimated',
  simulated: 'Simulated',
  unknown: 'Unknown',
};

/** Confidence order used when combining facts: the weakest input decides the label of a derived value. */
const RANK: Record<FactLabel, number> = {
  confirmed: 5,
  user_supplied: 4,
  provider_reported: 3,
  estimated: 2,
  simulated: 1,
  unknown: 0,
};

export function weakest(labels: readonly FactLabel[]): FactLabel {
  if (labels.length === 0) return 'unknown';
  return labels.reduce((a, b) => (RANK[b] < RANK[a] ? b : a));
}

export function isStale(p: Provenance, now: number): boolean {
  if (!p.retrievedAt || p.maxAgeHours === undefined) return false;
  const t = Date.parse(p.retrievedAt);
  if (Number.isNaN(t)) return true;
  return now - t > p.maxAgeHours * 3_600_000;
}

/**
 * Model or optimizer output can only ever produce `estimated` (or weaker) facts.
 * Attempts to claim a stronger label are downgraded; this is the guard that stops a
 * fabricated model fare from becoming a confirmed fact.
 */
export function fromUntrustedSource(p: Provenance, source: string): Provenance {
  const label: FactLabel = p.label === 'unknown' || p.label === 'simulated' ? p.label : 'estimated';
  return { ...p, label, source, confirmedBy: undefined };
}
