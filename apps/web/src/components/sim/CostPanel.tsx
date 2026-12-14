'use client';

import clsx from 'clsx';
import type { EngineResult, PlanDocument } from '@roamtwice/domain';
import { Badge } from '@/components/ui/primitives';
import { inr, inrDelta } from '@/lib/format';

interface Props {
  plan: PlanDocument;
  result: EngineResult;
  compareTo?: EngineResult;
  /** Ceilings visible to this viewer only (guest sandbox shows the sample ceilings). */
  ceilings?: Readonly<Record<string, number>>;
  focusTravelerId?: string | null;
}

export function CostPanel({ plan, result, compareTo, ceilings, focusTravelerId }: Props) {
  const ids = result.participants;
  const rows = plan.travelers.map((t) => {
    const s = result.travelers[t.id]!;
    const before = compareTo?.travelers[t.id];
    const ceiling = ceilings?.[t.id];
    return { t, s, delta: before ? s.costMinor - before.costMinor : 0, ceiling };
  });
  const byCategory = new Map<string, number>();
  for (const l of result.lines) {
    if (!ids.includes(l.travelerId) || l.amountMinor === null) continue;
    byCategory.set(l.category, (byCategory.get(l.category) ?? 0) + l.amountMinor);
  }
  const focus = focusTravelerId ?? ids[0];
  const myLines = result.lines.filter((l) => l.travelerId === focus);
  return (
    <div className="space-y-4">
      <table className="w-full text-sm">
        <caption className="sr-only">Cost per traveler</caption>
        <thead>
          <tr className="text-left text-xs uppercase tracking-wide text-ink-400">
            <th className="py-1 font-semibold">Traveler</th>
            <th className="py-1 text-right font-semibold">Share</th>
            {compareTo && <th className="py-1 text-right font-semibold">Change</th>}
            {ceilings && <th className="py-1 text-right font-semibold">Ceiling</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ t, s, delta, ceiling }) => {
            const over = ceiling !== undefined && s.costMinor > ceiling;
            return (
              <tr
                key={t.id}
                className={clsx('border-t border-white/5', s.withdrawn && 'opacity-50')}
              >
                <td className="py-1.5">
                  <span
                    className="mr-2 inline-block size-2 rounded-full"
                    style={{ background: t.color }}
                    aria-hidden
                  />
                  {t.name}
                  {s.withdrawn && <span className="ml-2 text-xs text-ink-400">not going</span>}
                </td>
                <td
                  className={clsx(
                    'py-1.5 text-right font-mono tabular-nums',
                    over && 'font-bold text-[#ffb3a8]',
                  )}
                >
                  {inr(s.costMinor)}
                  {!s.costKnown && (
                    <span className="ml-1 text-unknown" title="Some prices are unknown">
                      +?
                    </span>
                  )}
                </td>
                {compareTo && (
                  <td
                    className={clsx(
                      'py-1.5 text-right font-mono tabular-nums',
                      delta > 0 ? 'text-[#ffb3a8]' : delta < 0 ? 'text-[#7df0be]' : 'text-ink-400',
                    )}
                  >
                    {inrDelta(delta)}
                  </td>
                )}
                {ceilings && (
                  <td className="py-1.5 text-right">
                    {ceiling === undefined ? (
                      <span className="text-ink-400">—</span>
                    ) : over ? (
                      <Badge tone="risk">over by {inr(s.costMinor - ceiling)}</Badge>
                    ) : (
                      <Badge tone="ok">{inr(ceiling)}</Badge>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      <div>
        <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-400">
          Group total by category
        </h4>
        <ul className="grid grid-cols-2 gap-1 text-sm">
          {[...byCategory.entries()].map(([k, v]) => (
            <li key={k} className="flex justify-between rounded-lg bg-white/5 px-2 py-1">
              <span className="capitalize text-ink-200">{k}</span>
              <span className="font-mono tabular-nums">{inr(v)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-ink-400">
          Group total {inr(result.groupCostMinor)}
          {!result.groupCostKnown && ' (known subtotal — some prices missing)'}. Shared costs are
          split equally; remainders go to travelers in ID order.
        </p>
      </div>
      {focus && (
        <details className="rounded-xl bg-white/5 p-2 text-sm">
          <summary className="cursor-pointer font-semibold">
            Itemised for {plan.travelers.find((t) => t.id === focus)?.name}
          </summary>
          <ul className="mt-2 space-y-1">
            {myLines.map((l, i) => (
              <li key={`${l.chargeId}-${i}`} className="flex justify-between gap-2">
                <span className="text-ink-200">
                  {l.title} <span className="text-xs text-ink-400">· {l.status}</span>
                </span>
                <span className="font-mono tabular-nums">
                  {l.amountMinor === null ? 'unknown' : inr(l.amountMinor)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
