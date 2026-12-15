'use client';

import { useState } from 'react';
import type { PlanCommand, PlanDocument } from '@roamtwice/domain';
import { Field, inputClass } from '@/components/AppShell';
import { Button } from '@/components/ui/primitives';

/** Add an activity, meal or transfer with explicit, user-supplied duration and optional cost. */
export function AddStop({
  doc,
  saving,
  onAdd,
}: {
  doc: PlanDocument;
  saving: boolean;
  onAdd: (c: PlanCommand[], msg: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<'activity' | 'meal' | 'transit'>('activity');
  const [dayId, setDayId] = useState(doc.days[0]?.id ?? '');
  const [placeId, setPlaceId] = useState(doc.places.find((p) => !p.private)?.id ?? '');
  const [duration, setDuration] = useState(60);
  const [unknownDuration, setUnknownDuration] = useState(false);
  const [cost, setCost] = useState('');
  const [mode, setMode] = useState<'walk' | 'cab' | 'bus' | 'train' | 'car'>('cab');
  const dayEvents = doc.events.filter((e) => e.dayId === dayId);
  const tail =
    dayEvents.filter((e) => !dayEvents.some((x) => x.after.includes(e.id))).at(-1) ??
    doc.events
      .filter(
        (e) =>
          doc.days.findIndex((d) => d.id === e.dayId) < doc.days.findIndex((d) => d.id === dayId),
      )
      .at(-1);
  const [before, setBefore] = useState('');

  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        const id = `ev-${crypto.randomUUID().slice(0, 8)}`;
        const ev = {
          id,
          dayId,
          kind,
          title,
          ...(kind === 'transit'
            ? { fromPlaceId: placeId, toPlaceId: placeId, mode }
            : { placeId }),
          attendees: doc.travelers.map((t) => t.id),
          after: before ? [] : tail ? [tail.id] : [],
          durationMin: unknownDuration ? null : duration,
          provenance: {
            label: 'user_supplied' as const,
            source: 'Added in Trip Studio',
            retrievedAt: new Date().toISOString(),
          },
        };
        const cmds: PlanCommand[] = [
          { type: 'event.add', event: ev, beforeEventId: before || null },
        ];
        const rupees = Number(cost.replace(/[^\d.]/g, ''));
        if (cost.trim()) {
          cmds.push({
            type: 'charge.add',
            charge: {
              id: `ch-${id}`,
              title,
              category: kind === 'meal' ? 'food' : kind === 'transit' ? 'transport' : 'activity',
              amount: { amountMinor: Math.round(rupees * 100), currency: doc.currency },
              basis: 'per_person',
              beneficiaries: doc.travelers.map((t) => t.id),
              eventId: id,
              paidAt: 'event',
              status: 'estimate',
              provenance: { label: 'user_supplied', source: 'Entered in Trip Studio' },
            },
          });
        }
        onAdd(cmds, `Added ${title}`);
        setTitle('');
        setCost('');
      }}
    >
      <Field id="as-title" label="What">
        <input
          id="as-title"
          className={inputClass}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          maxLength={200}
          placeholder="Albert Hall Museum"
        />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field id="as-kind" label="Type">
          <select
            id="as-kind"
            className={inputClass}
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
          >
            <option value="activity">Activity</option>
            <option value="meal">Meal</option>
            <option value="transit">Transfer</option>
          </select>
        </Field>
        <Field id="as-day" label="Day">
          <select
            id="as-day"
            className={inputClass}
            value={dayId}
            onChange={(e) => setDayId(e.target.value)}
          >
            {doc.days.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field
        id="as-place"
        label={kind === 'transit' ? 'Going to' : 'Where'}
        hint="Choose a known place. New places with coordinates come from the place search (coming soon)."
      >
        <select
          id="as-place"
          className={inputClass}
          value={placeId}
          onChange={(e) => setPlaceId(e.target.value)}
        >
          {doc.places
            .filter((p) => !p.private)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
      </Field>
      {kind === 'transit' && (
        <Field id="as-mode" label="By">
          <select
            id="as-mode"
            className={inputClass}
            value={mode}
            onChange={(e) => setMode(e.target.value as typeof mode)}
          >
            <option value="cab">Cab</option>
            <option value="walk">Walk</option>
            <option value="bus">Bus</option>
            <option value="train">Train</option>
            <option value="car">Car</option>
          </select>
        </Field>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Field id="as-dur" label="Duration (min)">
          <input
            id="as-dur"
            type="number"
            min={0}
            max={1440}
            className={inputClass}
            value={duration}
            onChange={(e) => setDuration(Number(e.target.value))}
            disabled={unknownDuration}
          />
        </Field>
        <Field id="as-cost" label="Cost per person (₹)" hint="Leave blank if free or unknown.">
          <input
            id="as-cost"
            inputMode="decimal"
            className={inputClass}
            value={cost}
            onChange={(e) => setCost(e.target.value)}
          />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-xs text-ink-300">
        <input
          type="checkbox"
          checked={unknownDuration}
          onChange={(e) => setUnknownDuration(e.target.checked)}
        />{' '}
        I don&apos;t know how long this takes (later times become uncertain)
      </label>
      <Field id="as-before" label="Position">
        <select
          id="as-before"
          className={inputClass}
          value={before}
          onChange={(e) => setBefore(e.target.value)}
        >
          <option value="">At the end of the day</option>
          {dayEvents.map((e) => (
            <option key={e.id} value={e.id}>
              Before {e.title}
            </option>
          ))}
        </select>
      </Field>
      <Button type="submit" variant="primary" busy={saving}>
        Add to plan
      </Button>
    </form>
  );
}
