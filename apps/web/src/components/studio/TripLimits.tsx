'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { Traveler } from '@roamtwice/domain';
import { Field, inputClass } from '@/components/AppShell';
import { Button, Switch } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, ApiError } from '@/lib/api';
import { canEdit, type BranchHead } from '@/lib/trip';

type Limits = {
  maxWalkMinPerDay: string;
  maxContinuousSittingMin: string;
  restMinPerDay: string;
  noOvernightBus: boolean;
};

const fromTraveler = (t?: Traveler): Limits => ({
  maxWalkMinPerDay: t?.maxWalkMinPerDay ? String(t.maxWalkMinPerDay) : '',
  maxContinuousSittingMin: t?.maxContinuousSittingMin ? String(t.maxContinuousSittingMin) : '',
  restMinPerDay: t?.restMinPerDay ? String(t.restMinPerDay) : '',
  noOvernightBus: !!t?.avoidOvernight?.includes('bus'),
});

/**
 * F08 trip-only overrides: change your own limits for this trip as a normal revision. The saved
 * profile (Settings) is untouched, so later trips still start from the profile.
 */
export function TripLimits({ tripId, head }: { tripId: string; head: BranchHead }) {
  const qc = useQueryClient();
  const me = head.document.travelers.find((t) => t.id === head.me.travelerId);
  const [form, setForm] = useState<Limits>(() => fromTraveler(me));
  useEffect(() => setForm(fromTraveler(me)), [me]);

  const save = useMutation({
    mutationFn: () => {
      const num = (v: string) => (v.trim() ? Math.max(1, Math.round(Number(v))) : undefined);
      const others = (me?.avoidOvernight ?? []).filter((m) => m !== 'bus');
      const patch: Partial<Traveler> = {
        maxWalkMinPerDay: num(form.maxWalkMinPerDay),
        maxContinuousSittingMin: num(form.maxContinuousSittingMin),
        restMinPerDay: num(form.restMinPerDay),
        avoidOvernight: form.noOvernightBus ? [...others, 'bus'] : others,
      };
      return api(`/api/v1/trips/${tripId}/branches/${head.branch.id}/revisions`, {
        method: 'POST',
        json: {
          baseRevision: head.revision.number,
          message: 'Changed my limits for this trip',
          commands: [{ type: 'traveler.update', travelerId: head.me.travelerId, patch }],
        },
      });
    },
    onSuccess: () => {
      toast('Saved for this trip only. Your profile is unchanged.', 'ok');
      void qc.invalidateQueries({ queryKey: ['branch', tripId] });
    },
    onError: (e: Error) => {
      toast(
        e instanceof ApiError && e.code === 'stale_revision'
          ? 'The plan changed meanwhile. Reloaded; try again.'
          : e.message,
        'risk',
      );
      void qc.invalidateQueries({ queryKey: ['branch', tripId] });
    },
  });

  if (!me || !canEdit(head.me.role)) return null;
  const minutes = (key: keyof Omit<Limits, 'noOvernightBus'>) => ({
    inputMode: 'numeric' as const,
    className: inputClass,
    value: form[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      setForm({ ...form, [key]: e.target.value.replace(/[^\d]/g, '') }),
  });

  return (
    <section aria-labelledby="limits-h" className="rounded-2xl border border-white/10 p-3">
      <h3 id="limits-h" className="font-display text-base font-semibold">
        Your limits on this trip
      </h3>
      <p className="mt-1 text-xs text-ink-400">
        Only this trip. Your profile in Settings stays as it is. Leave blank for no limit.
      </p>
      <form
        className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field id="lim-walk" label="Walking per day (min)">
          <input id="lim-walk" {...minutes('maxWalkMinPerDay')} />
        </Field>
        <Field id="lim-sit" label="Longest sitting (min)">
          <input id="lim-sit" {...minutes('maxContinuousSittingMin')} />
        </Field>
        <Field id="lim-rest" label="Free time per day (min)">
          <input id="lim-rest" {...minutes('restMinPerDay')} />
        </Field>
        <div className="sm:col-span-3">
          <Switch
            id="lim-bus"
            label="No overnight buses for me"
            checked={form.noOvernightBus}
            onChange={(v) => setForm({ ...form, noOvernightBus: v })}
          />
        </div>
        <div className="sm:col-span-3">
          <Button type="submit" variant="secondary" size="sm" busy={save.isPending}>
            Save for this trip
          </Button>
        </div>
      </form>
    </section>
  );
}
