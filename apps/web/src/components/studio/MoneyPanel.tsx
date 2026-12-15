'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { Balance, ExpenseEntry, PlanDocument, Transfer } from '@roamtwice/domain';
import { inputClass } from '@/components/AppShell';
import { Button, ErrorNote, Spinner } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, newId } from '@/lib/api';
import { inr } from '@/lib/format';
import { canEdit } from '@/lib/trip';

/** Actual payments, refunds and settlements, separate from planned costs (F10 / stage 9). */
export function MoneyPanel({
  tripId,
  doc,
  me,
  role,
}: {
  tripId: string;
  doc: PlanDocument;
  me: string;
  role?: string;
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['expenses', tripId],
    queryFn: () =>
      api<{ items: ExpenseEntry[]; balances: Balance[]; settlement: Transfer[] }>(
        `/api/v1/trips/${tripId}/expenses`,
      ),
  });
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [payer, setPayer] = useState(me);
  const [split, setSplit] = useState<string[]>(doc.travelers.map((t) => t.id));
  const name = (id: string) => doc.travelers.find((t) => t.id === id)?.name ?? 'Traveler';
  const add = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api(`/api/v1/trips/${tripId}/expenses`, {
        method: 'POST',
        json: {
          clientId: newId('exp'),
          occurredAt: new Date().toISOString(),
          currency: doc.currency,
          ...body,
        },
      }),
    onSuccess: () => {
      setAmount('');
      setNote('');
      void qc.invalidateQueries({ queryKey: ['expenses', tripId] });
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  return (
    <div className="space-y-5 text-sm">
      {q.isLoading && <Spinner />}
      {q.error && <ErrorNote error={q.error} onRetry={() => q.refetch()} />}
      {canEdit(role) && (
        <form
          className="space-y-2 rounded-2xl bg-white/5 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            const minor = Math.round(Number(amount.replace(/[^\d.]/g, '')) * 100);
            if (!minor || !split.length) return toast('Enter an amount and who it was for', 'risk');
            add.mutate({
              kind: 'payment',
              amountMinor: minor,
              payerId: payer,
              split: split.map((travelerId) => ({ travelerId })),
              note: note || undefined,
            });
          }}
        >
          <h3 className="font-display text-base font-semibold">Record a payment</h3>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-ink-300">
              Amount (₹)
              <input
                inputMode="decimal"
                className={inputClass}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="1200"
                required
              />
            </label>
            <label className="text-xs text-ink-300">
              Paid by
              <select
                className={inputClass}
                value={payer}
                onChange={(e) => setPayer(e.target.value)}
              >
                {doc.travelers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <fieldset>
            <legend className="text-xs text-ink-300">Split equally between</legend>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {doc.travelers.map((t) => (
                <label
                  key={t.id}
                  className={`cursor-pointer rounded-pill px-3 py-1 text-xs font-semibold ${split.includes(t.id) ? 'bg-white text-ink-950' : 'bg-white/10'}`}
                >
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={split.includes(t.id)}
                    onChange={(e) =>
                      setSplit(
                        e.target.checked ? [...split, t.id] : split.filter((x) => x !== t.id),
                      )
                    }
                  />
                  {t.name}
                </label>
              ))}
            </div>
          </fieldset>
          <input
            className={inputClass}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What was it for? (optional)"
            maxLength={300}
            aria-label="Note"
          />
          <Button type="submit" size="sm" variant="primary" busy={add.isPending}>
            Add payment
          </Button>
        </form>
      )}
      {q.data && (
        <>
          <section>
            <h3 className="mb-1 font-display text-base font-semibold">Who owes whom</h3>
            {q.data.settlement.length === 0 ? (
              <p className="text-ink-300">Everyone is settled up.</p>
            ) : (
              <ul className="space-y-1">
                {q.data.settlement.map((t, i) => (
                  <li
                    key={i}
                    className="flex items-center justify-between rounded-xl bg-white/5 px-3 py-2"
                  >
                    <span>
                      {name(t.fromId)} → {name(t.toId)}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="font-mono">{inr(t.amountMinor, t.currency)}</span>
                      {canEdit(role) && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            add.mutate({
                              kind: 'settlement',
                              amountMinor: t.amountMinor,
                              payerId: t.fromId,
                              toId: t.toId,
                              currency: t.currency,
                              note: 'Settled outside RoamTwice',
                            })
                          }
                        >
                          Mark settled
                        </Button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-1 text-xs text-ink-400">
              RoamTwice records settlements you make elsewhere; it never moves money.
            </p>
          </section>
          <section>
            <h3 className="mb-1 font-display text-base font-semibold">Payments</h3>
            <ul className="space-y-1">
              {q.data.items.map((e) => (
                <li
                  key={e.id}
                  className="flex justify-between gap-2 rounded-xl bg-white/5 px-3 py-1.5"
                >
                  <span>
                    {e.kind === 'settlement'
                      ? `${name(e.payerId)} paid ${name(e.toId!)}`
                      : `${name(e.payerId)} paid${e.note ? ` · ${e.note}` : ''}`}
                  </span>
                  <span className="font-mono">{inr(e.amountMinor, e.currency)}</span>
                </li>
              ))}
              {q.data.items.length === 0 && (
                <li className="text-ink-300">No payments recorded yet.</li>
              )}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
