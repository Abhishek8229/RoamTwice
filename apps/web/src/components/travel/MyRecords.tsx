'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { PencilLine } from 'lucide-react';
import { Button, Card } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, newId } from '@/lib/api';
import { clock, dateLabel } from '@/lib/format';

interface Actual {
  id: string;
  travelerId: string;
  type: string;
  eventId: string | null;
  observedAt: string;
  payload: { corrects?: string; note?: string; minutes?: number } | null;
}

const LABEL: Record<string, string> = {
  checkin: 'Checked in',
  arrival: 'Arrived',
  skip: 'Skipped',
  delay: 'Running late',
};

/**
 * F10: view and correct your own observations. A correction is a new audited record; the
 * original stays, and replanning and learning use the corrected time.
 */
export function MyRecords({
  tripId,
  travelerId,
  zone,
  titleOf,
  online,
  onCorrected,
}: {
  tripId: string;
  travelerId: string;
  zone: string;
  titleOf: (eventId: string | null) => string;
  online: boolean;
  /** Refresh anything derived from records (offline pack, replan). */
  onCorrected?: () => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['actuals', tripId],
    queryFn: () => api<{ items: Actual[] }>(`/api/v1/trips/${tripId}/actuals`),
    enabled: online,
  });
  const [editing, setEditing] = useState<string | null>(null);
  const [time, setTime] = useState('');
  const correct = useMutation({
    mutationFn: (a: Actual) => {
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(
        new Date(a.observedAt),
      );
      const offset = Date.parse(a.observedAt) - Date.parse(`${day}T${localTime(a, zone)}:00Z`);
      const observedAt = new Date(Date.parse(`${day}T${time}:00Z`) + offset).toISOString();
      return api(`/api/v1/trips/${tripId}/actuals/${a.id}/correct`, {
        method: 'POST',
        json: { clientId: newId('fix'), observedAt, note: 'corrected by traveler' },
      });
    },
    onSuccess: () => {
      toast('Correction saved. The original record is kept for the history.', 'ok');
      setEditing(null);
      void qc.invalidateQueries({ queryKey: ['actuals', tripId] });
      onCorrected?.();
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });

  const rows = (q.data?.items ?? []).filter((a) => a.travelerId === travelerId);
  const corrections = new Map(
    rows
      .filter((a) => a.type === 'correction' && a.payload?.corrects)
      .map((a) => [a.payload!.corrects!, a]),
  );
  const originals = rows.filter((a) => a.type !== 'correction' && a.type !== 'note');
  if (!online || originals.length === 0) return null;

  return (
    <Card className="!border-black/10 !bg-white text-ink-950 print:hidden" aria-label="My records">
      <h3 className="flex items-center gap-2 font-semibold">
        <PencilLine className="size-4" /> What you recorded
      </h3>
      <ul className="mt-2 space-y-2 text-sm">
        {originals.map((a) => {
          const fix = corrections.get(a.id);
          const label = `${LABEL[a.type] ?? a.type}: ${titleOf(a.eventId)}`;
          return (
            <li key={a.id} className="rounded-xl bg-paper px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span>
                  {label} · {dateLabel(Date.parse(a.observedAt), zone).split(',')[0]}{' '}
                  {fix ? (
                    <>
                      <s className="text-ink-500">{clock(Date.parse(a.observedAt), zone)}</s>{' '}
                      <strong>{clock(Date.parse(fix.observedAt), zone)}</strong>{' '}
                      <span className="text-xs text-ink-600">(corrected)</span>
                    </>
                  ) : (
                    clock(Date.parse(a.observedAt), zone)
                  )}
                  {a.type === 'delay' && a.payload?.minutes ? ` · ${a.payload.minutes} min` : ''}
                </span>
                {a.type !== 'skip' && editing !== a.id && (
                  <Button
                    size="sm"
                    variant="light"
                    aria-label={`Correct the time of ${label}`}
                    onClick={() => {
                      setEditing(a.id);
                      setTime(localTime(fix ?? a, zone));
                    }}
                  >
                    Correct
                  </Button>
                )}
              </div>
              {editing === a.id && (
                <form
                  className="mt-2 flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (/^\d{2}:\d{2}$/.test(time)) correct.mutate(a);
                  }}
                >
                  <label htmlFor={`fix-${a.id}`} className="text-xs text-ink-700">
                    Actual time
                  </label>
                  <input
                    id={`fix-${a.id}`}
                    type="time"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                    className="h-10 rounded-xl border border-black/15 px-2"
                  />
                  <Button type="submit" size="sm" variant="primary" busy={correct.isPending}>
                    Save
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                    Cancel
                  </Button>
                </form>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** HH:MM of the record in the trip's zone. */
function localTime(a: { observedAt: string }, zone: string) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(a.observedAt));
}
