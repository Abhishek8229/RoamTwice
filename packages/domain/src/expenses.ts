import { allocate } from './money';

/**
 * Group expense ledger (F10 / stage 9). Entries are immutable; corrections are new
 * adjustment entries. Every entry carries a client-generated ID so offline replays
 * are idempotent: the same ID is applied once.
 */
export interface ExpenseEntry {
  readonly id: string;
  readonly kind: 'payment' | 'refund' | 'settlement' | 'adjustment';
  readonly currency: string;
  readonly amountMinor: number;
  /** Who paid (payment), who received the refund (refund), who sent money (settlement). */
  readonly payerId: string;
  /** Beneficiaries with optional integer weights (payments/refunds/adjustments). */
  readonly split?: readonly { readonly travelerId: string; readonly weight?: number }[];
  /** Recipient for settlements. */
  readonly toId?: string;
  readonly note?: string;
  readonly at: string;
}

export interface Balance {
  readonly travelerId: string;
  readonly currency: string;
  /** Positive: is owed money. Negative: owes money. */
  readonly netMinor: number;
  readonly paidMinor: number;
  readonly shareMinor: number;
}

export interface Transfer {
  readonly fromId: string;
  readonly toId: string;
  readonly currency: string;
  readonly amountMinor: number;
}

export function dedupe(entries: readonly ExpenseEntry[]): ExpenseEntry[] {
  const seen = new Set<string>();
  const out: ExpenseEntry[] = [];
  for (const e of entries) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

function shares(e: ExpenseEntry): { id: string; minor: number }[] {
  const split = [...(e.split ?? [])].sort((a, b) => a.travelerId.localeCompare(b.travelerId));
  if (split.length === 0) return [];
  const parts = allocate(
    { amountMinor: e.amountMinor, currency: e.currency },
    split.map((s) => s.weight ?? 1),
  );
  return split.map((s, i) => ({ id: s.travelerId, minor: parts[i]!.amountMinor }));
}

/** Net balances per traveler and currency. For each currency the nets sum to exactly zero. */
export function balances(entries: readonly ExpenseEntry[]): Balance[] {
  const map = new Map<string, { paid: number; share: number; net: number }>();
  const get = (id: string, cur: string) => {
    const k = `${cur}\u0000${id}`;
    let v = map.get(k);
    if (!v) {
      v = { paid: 0, share: 0, net: 0 };
      map.set(k, v);
    }
    return v;
  };
  for (const e of dedupe(entries)) {
    if (!Number.isSafeInteger(e.amountMinor))
      throw new RangeError('Amounts must be integer minor units');
    if (e.kind === 'settlement') {
      if (!e.toId) throw new Error('Settlement needs a recipient');
      get(e.payerId, e.currency).net += e.amountMinor;
      get(e.toId, e.currency).net -= e.amountMinor;
      continue;
    }
    const sign = e.kind === 'refund' ? -1 : 1;
    const payer = get(e.payerId, e.currency);
    payer.paid += sign * e.amountMinor;
    payer.net += sign * e.amountMinor;
    for (const s of shares(e)) {
      const b = get(s.id, e.currency);
      b.share += sign * s.minor;
      b.net -= sign * s.minor;
    }
  }
  return [...map.entries()]
    .map(([k, v]) => {
      const [currency, travelerId] = k.split('\u0000') as [string, string];
      return { travelerId, currency, netMinor: v.net, paidMinor: v.paid, shareMinor: v.share };
    })
    .sort(
      (a, b) => a.currency.localeCompare(b.currency) || a.travelerId.localeCompare(b.travelerId),
    );
}

/** Deterministic settlement plan: largest debtor pays largest creditor, ties by traveler ID. Never mixes currencies. */
export function settlementPlan(bals: readonly Balance[]): Transfer[] {
  const out: Transfer[] = [];
  const currencies = [...new Set(bals.map((b) => b.currency))].sort();
  for (const cur of currencies) {
    const debt = bals
      .filter((b) => b.currency === cur && b.netMinor < 0)
      .map((b) => ({ id: b.travelerId, v: -b.netMinor }));
    const cred = bals
      .filter((b) => b.currency === cur && b.netMinor > 0)
      .map((b) => ({ id: b.travelerId, v: b.netMinor }));
    const order = (a: { id: string; v: number }, b: { id: string; v: number }) =>
      b.v - a.v || a.id.localeCompare(b.id);
    while (debt.length && cred.length) {
      debt.sort(order);
      cred.sort(order);
      const d = debt[0]!;
      const c = cred[0]!;
      const amt = Math.min(d.v, c.v);
      out.push({ fromId: d.id, toId: c.id, currency: cur, amountMinor: amt });
      d.v -= amt;
      c.v -= amt;
      if (d.v === 0) debt.shift();
      if (c.v === 0) cred.shift();
    }
  }
  return out;
}
