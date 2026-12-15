'use client';

import { useMemo, useState } from 'react';
import clsx from 'clsx';
import { FileUp, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import type { Mode, PlanCommand, PlanDocument } from '@roamtwice/domain';
import { Field, inputClass } from '@/components/AppShell';
import { Badge, Button } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api } from '@/lib/api';

interface Extracted {
  fields: { field: string; value: string; confidence: 'low' | 'medium' }[];
  note: string;
  duplicateOf?: string | null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf,text/plain';

/** "14 Feb 2027" → "2027-02-14" (or null when it does not parse). */
function isoDate(v?: string): string | null {
  const m = v?.match(/^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/);
  if (!m) return null;
  const mi = MONTHS.indexOf(m[2]!.toLowerCase());
  return mi < 0 ? null : `${m[3]}-${String(mi + 1).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
}

/**
 * F01 import: upload a booking confirmation (or paste its text) privately, review every proposed
 * field, confirm money/date/passengers explicitly, then add it as a fixed booking. The booking
 * reference stays on the private upload; only a pointer goes into the shared plan.
 */
export function ImportBooking({
  tripId,
  doc,
  saving,
  onAdd,
}: {
  tripId: string;
  doc: PlanDocument;
  saving: boolean;
  onAdd: (c: PlanCommand[], msg: string) => Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const [pasted, setPasted] = useState('');
  const [link, setLink] = useState('');
  const [upload, setUpload] = useState<{ id: string; extracted: Extracted } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = async (blob: Blob, mime: string) => {
    setBusy(true);
    setError(null);
    try {
      const intent = await api<{ uploadId: string }>(`/api/v1/trips/${tripId}/uploads/intent`, {
        method: 'POST',
        json: { mime, bytes: blob.size, purpose: 'booking' },
      });
      const put = await fetch(`/api/v1/uploads/${intent.uploadId}/content`, {
        method: 'PUT',
        headers: { 'content-type': mime },
        body: blob,
        credentials: 'include',
      });
      if (!put.ok) throw new Error('The upload did not finish. Check your connection and retry.');
      const r = await api<{ uploadId: string; extracted: Extracted }>(
        `/api/v1/uploads/${intent.uploadId}/confirm`,
        { method: 'POST', json: {} },
      );
      setUpload({ id: r.uploadId, extracted: r.extracted });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!upload)
    return (
      <div className="space-y-3 text-sm">
        <p className="text-ink-300">
          Import a train, bus or flight confirmation. The file stays private to you; we propose
          details and you confirm each one before anything changes in the plan.
        </p>
        <label
          className={clsx(
            'tactile flex cursor-pointer flex-col items-center gap-2 rounded-2xl border border-dashed border-white/25 p-5 text-center hover:border-saffron',
            busy && 'pointer-events-none opacity-60',
          )}
        >
          <FileUp className="size-6 text-saffron" aria-hidden />
          <span className="font-semibold">Choose a confirmation file</span>
          <span className="text-xs text-ink-400">
            PDF tickets are read automatically; for photos (JPEG, PNG, WebP) you type the details
          </span>
          <input
            type="file"
            accept={ACCEPT}
            className="sr-only"
            aria-label="Booking confirmation file"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void send(f, f.type || 'application/octet-stream');
              e.target.value = '';
            }}
          />
        </label>
        <Field id="ib-paste" label="…or paste the confirmation text">
          <textarea
            id="ib-paste"
            className={clsx(inputClass, 'min-h-24 py-2')}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
            maxLength={20000}
            placeholder="PNR 4521789630 · Train 12015 · Dep 06:00 · 14 Feb 2027 · 3 passengers · ₹2,355"
          />
        </Field>
        <Button
          variant="secondary"
          busy={busy}
          disabled={!pasted.trim()}
          onClick={() => void send(new Blob([pasted], { type: 'text/plain' }), 'text/plain')}
        >
          Read pasted text
        </Button>
        <form
          className="flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!link.trim()) return;
            setBusy(true);
            setError(null);
            try {
              const r = await api<
                | { restricted: true; message: string }
                | { restricted?: false; uploadId: string; extracted: Extracted }
              >(`/api/v1/trips/${tripId}/imports/url`, {
                method: 'POST',
                json: { url: link.trim() },
              });
              if (r.restricted) setError(r.message);
              else setUpload({ id: r.uploadId, extracted: r.extracted });
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label htmlFor="ib-link" className="sr-only">
            Link to a booking page
          </label>
          <input
            id="ib-link"
            type="url"
            inputMode="url"
            placeholder="…or paste a link to a booking page"
            className={clsx(inputClass, 'h-10 min-w-0 flex-1 text-sm')}
            value={link}
            onChange={(e) => setLink(e.target.value)}
          />
          <Button type="submit" variant="ghost" size="sm" busy={busy} disabled={!link.trim()}>
            Read link
          </Button>
        </form>
        {error && (
          <p role="alert" className="text-risk">
            {error}
          </p>
        )}
      </div>
    );

  return (
    <ReviewBooking
      key={upload.id}
      uploadId={upload.id}
      extracted={upload.extracted}
      doc={doc}
      saving={saving}
      onCancel={async (remove) => {
        if (remove) await api(`/api/v1/uploads/${upload.id}`, { method: 'DELETE' }).catch(() => {});
        setUpload(null);
        setPasted('');
      }}
      onAdd={async (cmds, msg) => {
        try {
          await onAdd(cmds, msg);
        } catch {
          return; // not saved (conflict or error was already shown); keep the review open
        }
        setUpload(null);
        setPasted('');
      }}
    />
  );
}

function ReviewBooking({
  uploadId,
  extracted,
  doc,
  saving,
  onAdd,
  onCancel,
}: {
  uploadId: string;
  extracted: Extracted;
  doc: PlanDocument;
  saving: boolean;
  onAdd: (c: PlanCommand[], msg: string) => Promise<void>;
  onCancel: (removeOriginal: boolean) => Promise<void>;
}) {
  const f = useMemo(
    () => Object.fromEntries(extracted.fields.map((x) => [x.field, x])),
    [extracted.fields],
  );
  const publicPlaces = doc.places.filter((p) => !p.private);
  const stations = publicPlaces.filter((p) =>
    ['station', 'bus_stand', 'airport', 'city'].includes(p.kind),
  );
  const fromOptions = [...doc.places.filter((p) => p.private), ...publicPlaces];
  const date = isoDate(f.date?.value);
  const day = doc.days.find((d) => d.date === date);
  const [mode, setMode] = useState<Mode>((f.mode?.value as Mode | undefined) ?? 'train');
  const [title, setTitle] = useState(
    `Booked ${f.mode?.value ?? 'train'}${f.bookingReference ? ` (ref ••${f.bookingReference.value.slice(-3)})` : ''}`,
  );
  const [dayId, setDayId] = useState(day?.id ?? doc.days[0]!.id);
  const [time, setTime] = useState(f.departureTime?.value ?? '');
  const [duration, setDuration] = useState(f.durationMin?.value ?? '');
  const [from, setFrom] = useState(fromOptions[0]?.id ?? '');
  const [to, setTo] = useState(stations[0]?.id ?? publicPlaces[0]?.id ?? '');
  const [who, setWho] = useState<string[]>(() => {
    const n = Number(f.passengers?.value ?? doc.travelers.length);
    return doc.travelers.slice(0, Math.max(1, Math.min(n, doc.travelers.length))).map((t) => t.id);
  });
  const [amount, setAmount] = useState(f.amount?.value ?? '');
  const [confirmed, setConfirmed] = useState({ when: false, money: false, people: false });
  const [allowDuplicate, setAllowDuplicate] = useState(false);

  const dateMismatch = !!f.date && !day;
  const paxMismatch = !!f.passengers && Number(f.passengers.value) !== who.length;
  const sameInPlan = doc.events.find(
    (e) =>
      e.bookingId === `upload:${uploadId}` ||
      (e.kind === 'transit' &&
        e.mode === mode &&
        e.dayId === dayId &&
        e.fixedStart === time &&
        e.fromPlaceId === from &&
        e.toPlaceId === to),
  );
  const duplicate = !!extracted.duplicateOf || !!sameInPlan;
  const needs = {
    when: !!(f.date || f.departureTime),
    money: !!f.amount || !!amount.trim(),
    people: !!f.passengers,
  };
  const ready =
    title.trim() &&
    /^\d{2}:\d{2}$/.test(time) &&
    from &&
    to &&
    from !== to &&
    who.length > 0 &&
    (!needs.when || confirmed.when) &&
    (!needs.money || confirmed.money) &&
    (!needs.people || confirmed.people) &&
    (!duplicate || allowDuplicate);

  const badge = (field: string) =>
    f[field] ? <Badge tone="unknown">from file · {f[field].confidence} confidence</Badge> : null;

  return (
    <form
      aria-label="Review imported booking"
      className="space-y-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        const id = `ev-${crypto.randomUUID().slice(0, 8)}`;
        const now = new Date().toISOString();
        const provenance = {
          label: 'user_supplied' as const,
          source: 'Booking confirmation, reviewed and confirmed by the traveler',
          retrievedAt: now,
        };
        const cmds: PlanCommand[] = [
          {
            type: 'event.add',
            event: {
              id,
              dayId,
              kind: 'transit',
              title: title.trim(),
              fromPlaceId: from,
              toPlaceId: to,
              mode,
              attendees: who,
              after: [],
              fixedStart: time,
              durationMin: duration.trim() ? Number(duration) : null,
              bookingId: `upload:${uploadId}`,
              provenance,
            },
          },
        ];
        const rupees = Number(amount.replace(/[^\d.]/g, ''));
        if (amount.trim() && rupees > 0)
          cmds.push({
            type: 'charge.add',
            charge: {
              id: `ch-${id}`,
              title: title.trim(),
              category: 'transport',
              amount: { amountMinor: Math.round(rupees * 100), currency: doc.currency },
              basis: 'shared_equal',
              beneficiaries: who,
              eventId: id,
              paidAt: 'before_trip',
              status: 'booked',
              provenance,
            },
          });
        void onAdd(cmds, `Imported ${title.trim()}`);
      }}
    >
      <p className="flex items-start gap-2 rounded-xl bg-white/5 p-2 text-xs text-ink-300">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden />
        {extracted.note} The booking reference stays with your private file and is not shared with
        the group.
      </p>
      {extracted.fields.length === 0 && (
        <p className="text-xs text-warn">No details could be read. Fill them in below.</p>
      )}
      {duplicate && (
        <div role="alert" className="rounded-xl border border-warn/50 bg-warn/10 p-2 text-xs">
          <p className="flex items-center gap-1 font-semibold text-warn">
            <TriangleAlert className="size-4" aria-hidden /> Possible duplicate
          </p>
          <p className="mt-1">
            {sameInPlan
              ? `The plan already has “${sameInPlan.title}” with the same route and time.`
              : 'You already imported a booking with this reference.'}
          </p>
          <label className="mt-1 flex items-center gap-2">
            <input
              type="checkbox"
              checked={allowDuplicate}
              onChange={(e) => setAllowDuplicate(e.target.checked)}
            />
            It is a separate booking; add it anyway
          </label>
        </div>
      )}
      <Field id="ib-title" label="Title">
        <input
          id="ib-title"
          className={inputClass}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
          required
        />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field id="ib-mode" label="Mode">
          <select
            id="ib-mode"
            className={inputClass}
            value={mode}
            onChange={(e) => setMode(e.target.value as Mode)}
          >
            <option value="train">Train</option>
            <option value="bus">Bus</option>
            <option value="flight">Flight</option>
            <option value="car">Car</option>
          </select>
        </Field>
        <div className="flex items-end pb-2">{badge('mode')}</div>
      </div>
      <fieldset className="space-y-2 rounded-2xl border border-white/10 p-3">
        <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-ink-400">
          When {badge('date')}
        </legend>
        <div className="grid grid-cols-3 gap-2">
          <Field id="ib-day" label="Day">
            <select
              id="ib-day"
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
          <Field id="ib-time" label="Departs">
            <input
              id="ib-time"
              type="time"
              className={inputClass}
              value={time}
              onChange={(e) => setTime(e.target.value)}
              required
            />
          </Field>
          <Field id="ib-dur" label="Duration (min)" hint="Blank = unknown">
            <input
              id="ib-dur"
              inputMode="numeric"
              className={inputClass}
              value={duration}
              onChange={(e) => setDuration(e.target.value.replace(/\D/g, ''))}
            />
          </Field>
        </div>
        {dateMismatch && (
          <p className="text-xs text-warn">
            The file says {f.date!.value}, which is not one of this trip&apos;s days. Pick the right
            day or check the booking.
          </p>
        )}
        {needs.when && (
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={confirmed.when}
              onChange={(e) => setConfirmed({ ...confirmed, when: e.target.checked })}
            />
            I checked the date and departure time against the booking
          </label>
        )}
      </fieldset>
      <div className="grid grid-cols-2 gap-2">
        <Field id="ib-from" label="From">
          <select
            id="ib-from"
            className={inputClass}
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          >
            {fromOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field id="ib-to" label="To">
          <select
            id="ib-to"
            className={inputClass}
            value={to}
            onChange={(e) => setTo(e.target.value)}
          >
            {publicPlaces.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {from === to && <p className="text-xs text-risk">From and To must be different places.</p>}
      <fieldset className="space-y-2 rounded-2xl border border-white/10 p-3">
        <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-ink-400">
          Travelers {badge('passengers')}
        </legend>
        <div className="flex flex-wrap gap-1.5">
          {doc.travelers.map((t) => {
            const on = who.includes(t.id);
            return (
              <label
                key={t.id}
                className={clsx(
                  'cursor-pointer rounded-pill px-3 py-1.5 text-xs font-semibold',
                  on ? 'bg-white text-ink-950' : 'bg-white/10',
                )}
              >
                <input
                  type="checkbox"
                  className="sr-only"
                  checked={on}
                  onChange={(e) =>
                    setWho(e.target.checked ? [...who, t.id] : who.filter((x) => x !== t.id))
                  }
                />
                {t.name}
              </label>
            );
          })}
        </div>
        {paxMismatch && (
          <p className="text-xs text-warn">
            The file lists {f.passengers!.value} passenger(s); {who.length} selected.
          </p>
        )}
        {needs.people && (
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={confirmed.people}
              onChange={(e) => setConfirmed({ ...confirmed, people: e.target.checked })}
            />
            These are the people on the booking
          </label>
        )}
      </fieldset>
      <fieldset className="space-y-2 rounded-2xl border border-white/10 p-3">
        <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-ink-400">
          Total paid {badge('amount')}
        </legend>
        <Field id="ib-amount" label="Total for everyone (₹)" hint="Split equally; adjust in Money.">
          <input
            id="ib-amount"
            inputMode="decimal"
            className={inputClass}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </Field>
        {needs.money && (
          <label className="flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={confirmed.money}
              onChange={(e) => setConfirmed({ ...confirmed, money: e.target.checked })}
            />
            The amount matches what was paid
          </label>
        )}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={saving} disabled={!ready}>
          Add booking to plan
        </Button>
        <Button type="button" variant="ghost" onClick={() => void onCancel(false)}>
          Back
        </Button>
        <Button
          type="button"
          variant="ghost"
          icon={<Trash2 className="size-4" />}
          onClick={() => void onCancel(true).then(() => toast('Original file deleted.', 'ok'))}
        >
          Discard and delete file
        </Button>
      </div>
      {!ready && (
        <p className="text-xs text-ink-400" aria-live="polite">
          {duplicate && !allowDuplicate
            ? 'This looks like a booking already in the plan. Confirm it is separate (top of the form) or go back.'
            : !/^\d{2}:\d{2}$/.test(time)
              ? 'Enter the departure time.'
              : from === to
                ? 'Choose different From and To places.'
                : who.length === 0
                  ? 'Select at least one traveler.'
                  : 'Tick each confirmation to continue.'}
        </p>
      )}
    </form>
  );
}
