import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  allocate,
  allocateEqual,
  add,
  balances,
  classifyLocalTime,
  convert,
  CurrencyMismatchError,
  formatMoney,
  fromUntrustedSource,
  intersectAll,
  major,
  money,
  settlementPlan,
  sharedUsableTime,
  subtract,
  toInstant,
  toLocal,
  totalLength,
  union,
  HOUR,
  LocalTimeError,
  type ExpenseEntry,
} from '../src';

describe('money', () => {
  it('splits ₹100.00 three ways as 33.34, 33.33, 33.33', () => {
    expect(allocateEqual(major(100), 3).map((m) => m.amountMinor)).toEqual([3334, 3333, 3333]);
  });

  it('allocation always conserves the total (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -10_000_000, max: 10_000_000 }),
        fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 1, maxLength: 12 }),
        (amount, weights) => {
          const parts = allocate(money(amount, 'INR'), weights);
          expect(parts.reduce((a, p) => a + p.amountMinor, 0)).toBe(amount);
        },
      ),
    );
  });

  it('refuses to add across currencies', () => {
    expect(() => add(major(1, 'INR'), major(1, 'USD'))).toThrow(CurrencyMismatchError);
  });

  it('conversion needs an explicit rate fact and returns null when missing', () => {
    expect(convert(major(10, 'USD'), undefined, 'INR')).toBeNull();
    const r = convert(
      major(10, 'USD'),
      {
        id: 'fx1',
        from: 'USD',
        to: 'INR',
        rate: '83.25',
        retrievedAt: '2026-01-01T00:00:00Z',
        source: 'test',
      },
      'INR',
    );
    expect(r).toEqual(money(83250, 'INR'));
  });

  it('formats rupees with Indian grouping', () => {
    expect(formatMoney(major(123456))).toBe('₹1,23,456');
  });

  it('rejects non-integer minor units', () => {
    expect(() => money(10.5, 'INR')).toThrow(RangeError);
  });
});

describe('time', () => {
  it('detects nonexistent and ambiguous local times around DST', () => {
    expect(classifyLocalTime({ date: '2027-03-14', time: '02:30', zone: 'America/New_York' })).toBe(
      'nonexistent',
    );
    expect(classifyLocalTime({ date: '2027-11-07', time: '01:30', zone: 'America/New_York' })).toBe(
      'ambiguous',
    );
    expect(classifyLocalTime({ date: '2027-02-14', time: '18:30', zone: 'Asia/Kolkata' })).toBe(
      'ok',
    );
    expect(() =>
      toInstant({ date: '2027-11-07', time: '01:30', zone: 'America/New_York' }),
    ).toThrow(LocalTimeError);
    const earlier = toInstant(
      { date: '2027-11-07', time: '01:30', zone: 'America/New_York' },
      'earlier',
    );
    const later = toInstant(
      { date: '2027-11-07', time: '01:30', zone: 'America/New_York' },
      'later',
    );
    expect(later - earlier).toBe(HOUR);
  });

  it('cross-zone arrival keeps the absolute instant', () => {
    const dep = toInstant({ date: '2027-02-14', time: '23:30', zone: 'Asia/Kolkata' });
    const arr = dep + 3 * HOUR;
    expect(toLocal(arr, 'Asia/Kathmandu')).toMatchObject({ date: '2027-02-15', time: '02:45' });
  });
});

describe('intervals and shared time', () => {
  it('09:00–17:00 ∩ 11:00–19:00 = 6 h; a shared 30-min transfer leaves 5.5 h (not double-counted)', () => {
    const h = (x: number) => x * 60;
    const r = sharedUsableTime(
      [
        { travelerId: 'a', windows: [{ start: h(9), end: h(17) }] },
        { travelerId: 'b', windows: [{ start: h(11), end: h(19) }] },
      ],
      [{ start: h(13), end: h(13.5) }],
    );
    expect(r.sharedLength).toBe(360);
    expect(r.usableLength).toBe(330);
  });

  it('union/intersection/subtraction invariants (property)', () => {
    const iv = fc
      .tuple(fc.integer({ min: 0, max: 1000 }), fc.integer({ min: 0, max: 200 }))
      .map(([s, l]) => ({ start: s, end: s + l }));
    fc.assert(
      fc.property(fc.array(iv, { maxLength: 8 }), fc.array(iv, { maxLength: 8 }), (a, b) => {
        const inter = totalLength(intersectAll([a, b]));
        expect(inter).toBeLessThanOrEqual(Math.min(totalLength(a), totalLength(b)));
        expect(totalLength(subtract(a, b)) + totalLength(intersectAll([a, b]))).toBe(
          totalLength(union(a)),
        );
      }),
    );
  });
});

describe('expenses', () => {
  const base: ExpenseEntry[] = [
    {
      id: 'e1',
      kind: 'payment',
      currency: 'INR',
      amountMinor: 10000,
      payerId: 'a',
      split: [{ travelerId: 'a' }, { travelerId: 'b' }, { travelerId: 'c' }],
      at: '2027-02-13T10:00:00Z',
    },
    {
      id: 'e2',
      kind: 'payment',
      currency: 'INR',
      amountMinor: 3000,
      payerId: 'b',
      split: [{ travelerId: 'b' }, { travelerId: 'c' }],
      at: '2027-02-13T11:00:00Z',
    },
  ];

  it('nets sum to zero per currency, including refunds and settlements', () => {
    const entries: ExpenseEntry[] = [
      ...base,
      {
        id: 'e3',
        kind: 'refund',
        currency: 'INR',
        amountMinor: 1000,
        payerId: 'a',
        split: [{ travelerId: 'a' }, { travelerId: 'b' }, { travelerId: 'c' }],
        at: '2027-02-13T12:00:00Z',
      },
      {
        id: 'e4',
        kind: 'settlement',
        currency: 'INR',
        amountMinor: 500,
        payerId: 'c',
        toId: 'a',
        at: '2027-02-14T12:00:00Z',
      },
      {
        id: 'u1',
        kind: 'payment',
        currency: 'USD',
        amountMinor: 900,
        payerId: 'c',
        split: [{ travelerId: 'a' }, { travelerId: 'c' }],
        at: '2027-02-14T12:00:00Z',
      },
    ];
    const b = balances(entries);
    for (const cur of ['INR', 'USD'])
      expect(b.filter((x) => x.currency === cur).reduce((s, x) => s + x.netMinor, 0)).toBe(0);
  });

  it('duplicate offline replay is applied once', () => {
    expect(balances([...base, base[0]!])).toEqual(balances(base));
  });

  it('settlement plan clears every balance', () => {
    const b = balances(base);
    const plan = settlementPlan(b);
    const after = new Map(b.map((x) => [x.travelerId, x.netMinor]));
    for (const t of plan) {
      after.set(t.fromId, after.get(t.fromId)! + t.amountMinor);
      after.set(t.toId, after.get(t.toId)! - t.amountMinor);
    }
    expect([...after.values()].every((v) => v === 0)).toBe(true);
  });
});

describe('provenance', () => {
  it('a model-produced "confirmed" fare is downgraded to estimated', () => {
    const p = fromUntrustedSource(
      { label: 'confirmed', source: 'model', confirmedBy: 'model' },
      'AI suggestion',
    );
    expect(p.label).toBe('estimated');
    expect(p.confirmedBy).toBeUndefined();
  });
});
