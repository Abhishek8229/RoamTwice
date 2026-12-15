'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { Preferences } from '@roamtwice/contracts';
import { AppShell, Field, inputClass, PageTitle } from '@/components/AppShell';
import { PreferenceSuggestions, type PrefSuggestion } from '@/components/PreferenceSuggestions';
import { Button, Card, ErrorNote, Spinner, Switch } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api } from '@/lib/api';
import { signOut } from '@/lib/auth-client';
import { usePrefs, useReducedMotion } from '@/lib/prefs';
import { useRequireUser } from '@/lib/useRequireUser';
import { purgeOfflineData } from '@/lib/offline';

interface Me {
  user: { id: string; name: string; email: string };
  profile: {
    preferences: Preferences;
    personalization: boolean;
    suggestions: PrefSuggestion[];
  };
  activeSessions: number;
  moderator?: boolean;
}

export default function SettingsPage() {
  const [leaving, setLeaving] = useState(false);
  const { user } = useRequireUser({ redirect: !leaving });
  const qc = useQueryClient();
  const router = useRouter();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/api/v1/me'), enabled: !!user });
  const [prefs, setPrefsState] = useState<Preferences>({});
  const [personalization, setPersonalization] = useState(true);
  const local = usePrefs();
  const reduced = useReducedMotion();
  const [confirm, setConfirm] = useState('');
  useEffect(() => {
    if (me.data) {
      setPrefsState(me.data.profile.preferences ?? {});
      setPersonalization(me.data.profile.personalization);
    }
  }, [me.data]);
  const save = useMutation({
    mutationFn: () =>
      api('/api/v1/me/profile', {
        method: 'PATCH',
        json: { preferences: clean(prefs), personalization },
      }),
    onSuccess: () => {
      toast(
        'Preferences saved. They apply to new trips; trip-only overrides live on each trip.',
        'ok',
      );
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  const decide = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'accept' | 'decline' }) =>
      api(`/api/v1/me/profile/suggestions/${id}`, { method: 'POST', json: { decision } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
  if (!user || me.isLoading)
    return (
      <AppShell>
        <Spinner />
      </AppShell>
    );
  const set = <K extends keyof Preferences>(k: K, v: Preferences[K]) =>
    setPrefsState({ ...prefs, [k]: v });

  return (
    <AppShell>
      <PageTitle kicker={user.email} title="Settings" />
      {me.error && <ErrorNote error={me.error} onRetry={() => me.refetch()} />}
      {me.data?.moderator && (
        <p className="mb-4 text-sm">
          You are a community moderator.{' '}
          <Link href="/moderation" className="font-semibold text-saffron underline">
            Review reports
          </Link>
        </p>
      )}
      <div className="grid gap-5 md:grid-cols-2">
        <Card>
          <h2 className="font-display text-lg font-semibold">Travel profile</h2>
          <p className="mt-1 text-xs text-ink-400">
            Optional. Used as explicit constraints when planning — never to infer anything about
            your health.
          </p>
          <form
            className="mt-4 space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate();
            }}
          >
            <Field id="pace" label="Pace">
              <select
                id="pace"
                className={inputClass}
                value={prefs.pace ?? ''}
                onChange={(e) => set('pace', (e.target.value || undefined) as Preferences['pace'])}
              >
                <option value="">No preference</option>
                <option value="relaxed">Relaxed</option>
                <option value="balanced">Balanced</option>
                <option value="packed">Packed</option>
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field id="wake" label="Usual wake time">
                <input
                  id="wake"
                  type="time"
                  className={inputClass}
                  value={prefs.wakeTime ?? ''}
                  onChange={(e) => set('wakeTime', e.target.value || undefined)}
                />
              </Field>
              <Field id="walk" label="Comfortable walking (min/day)">
                <input
                  id="walk"
                  type="number"
                  min={10}
                  max={600}
                  className={inputClass}
                  value={prefs.maxWalkMinPerDay ?? ''}
                  onChange={(e) =>
                    set('maxWalkMinPerDay', e.target.value ? Number(e.target.value) : undefined)
                  }
                />
              </Field>
            </div>
            <Field
              id="sit"
              label="Longest sitting without a break (min)"
              hint="Legs longer than this are flagged, so you can add breaks."
            >
              <input
                id="sit"
                type="number"
                min={30}
                max={1440}
                className={inputClass}
                value={prefs.maxContinuousSittingMin ?? ''}
                onChange={(e) =>
                  set(
                    'maxContinuousSittingMin',
                    e.target.value ? Number(e.target.value) : undefined,
                  )
                }
              />
            </Field>
            <Field
              id="rest"
              label="Daily slack (min)"
              hint="Unplanned time kept free each day for rest or running late."
            >
              <input
                id="rest"
                type="number"
                min={0}
                max={600}
                className={inputClass}
                value={prefs.restMinPerDay ?? ''}
                onChange={(e) =>
                  set('restMinPerDay', e.target.value ? Number(e.target.value) : undefined)
                }
              />
            </Field>
            <Field id="acc" label="Accommodation">
              <select
                id="acc"
                className={inputClass}
                value={prefs.accommodation ?? ''}
                onChange={(e) =>
                  set(
                    'accommodation',
                    (e.target.value || undefined) as Preferences['accommodation'],
                  )
                }
              >
                <option value="">No preference</option>
                <option value="hostel">Hostel</option>
                <option value="budget">Budget</option>
                <option value="mid">Mid-range</option>
                <option value="premium">Premium</option>
              </select>
            </Field>
            <fieldset>
              <legend className="text-sm font-semibold">Avoid overnight travel by</legend>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {(['bus', 'car', 'train', 'flight'] as const).map((m) => {
                  const on = prefs.avoidOvernight?.includes(m) ?? false;
                  return (
                    <label
                      key={m}
                      className={`cursor-pointer rounded-pill px-3 py-1.5 text-sm font-semibold ${on ? 'bg-white text-ink-950' : 'bg-white/10'}`}
                    >
                      <input
                        type="checkbox"
                        className="sr-only"
                        checked={on}
                        onChange={(e) =>
                          set(
                            'avoidOvernight',
                            e.target.checked
                              ? [...(prefs.avoidOvernight ?? []), m]
                              : (prefs.avoidOvernight ?? []).filter((x) => x !== m),
                          )
                        }
                      />
                      {m}
                    </label>
                  );
                })}
              </div>
            </fieldset>
            <Switch
              id="perso"
              label="Learn from my trips"
              description="After a trip we may suggest updates. Nothing changes until you accept."
              checked={personalization}
              onChange={setPersonalization}
            />
            <div className="flex gap-2">
              <Button type="submit" variant="primary" busy={save.isPending}>
                Save profile
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() =>
                  api('/api/v1/me/profile/reset', { method: 'POST' }).then(() =>
                    qc.invalidateQueries({ queryKey: ['me'] }),
                  )
                }
              >
                Reset
              </Button>
            </div>
          </form>
          {me.data?.profile.suggestions.some((s) => !s.status) ? (
            <div className="mt-4 space-y-2">
              <h3 className="text-sm font-semibold">Suggested from your trips</h3>
              <PreferenceSuggestions
                items={me.data.profile.suggestions}
                busyId={decide.isPending ? decide.variables?.id : null}
                onDecide={(id, decision) => decide.mutate({ id, decision })}
              />
            </div>
          ) : null}
        </Card>
        <div className="space-y-5">
          <Card>
            <h2 className="font-display text-lg font-semibold">Display and accessibility</h2>
            <div className="mt-2">
              <Switch
                id="rm"
                label="Reduce motion"
                description={
                  local.reducedMotion === null ? 'Following your system setting' : 'Set here'
                }
                checked={reduced}
                onChange={(v) => local.set({ reducedMotion: v })}
              />
              <Switch
                id="lp"
                label="Low-power graphics"
                description={
                  local.autoDowngraded && local.lowPower
                    ? 'Turned on automatically because playback was slow on this device'
                    : 'Turns off terrain and 3D buildings, lowers resolution'
                }
                checked={local.lowPower}
                onChange={(v) =>
                  local.set({ lowPower: v, graphicsAuto: false, autoDowngraded: false })
                }
              />
              <Switch
                id="tr"
                label="Terrain"
                checked={local.terrain}
                onChange={(v) => local.set({ terrain: v })}
              />
              <Switch
                id="bd"
                label="3D buildings"
                checked={local.buildings}
                onChange={(v) => local.set({ buildings: v })}
              />
              <Switch
                id="mm"
                label="Detailed online map (OpenFreeMap)"
                description="Off = the bundled offline map"
                checked={local.mapMode === 'openfreemap'}
                onChange={(v) => local.set({ mapMode: v ? 'openfreemap' : 'local' })}
              />
            </div>
          </Card>
          <Card>
            <h2 className="font-display text-lg font-semibold">Your data</h2>
            <div className="mt-3 flex flex-wrap gap-2">
              <a
                href="/api/v1/me/export"
                className="tactile inline-flex h-10 items-center rounded-pill bg-ink-700 px-4 text-sm font-semibold"
              >
                Download my data (JSON)
              </a>
              <Button
                size="md"
                variant="secondary"
                onClick={() =>
                  api<{ revoked: number }>('/api/v1/me/sessions/revoke-others', {
                    method: 'POST',
                  }).then((r) => toast(`Signed out ${r.revoked} other session(s)`, 'ok'))
                }
              >
                Sign out other devices ({Math.max(0, (me.data?.activeSessions ?? 1) - 1)})
              </Button>
              <Button
                size="md"
                variant="ghost"
                onClick={async () => {
                  setLeaving(true);
                  await purgeOfflineData();
                  await signOut();
                  router.push('/');
                }}
              >
                Sign out
              </Button>
            </div>
          </Card>
          <Card className="border-risk/40">
            <h2 className="font-display text-lg font-semibold text-[#ffb3a8]">Delete account</h2>
            <p className="mt-1 text-sm text-ink-300">
              Removes your sign-in, profile, private trip inputs and location grants. Trips only you
              were on are deleted; shared trips pass to another organiser and show you as “Deleted
              traveler”. Copies you downloaded are not affected.
            </p>
            <label className="mt-3 block text-xs text-ink-300">
              Type DELETE to confirm
              <input
                className={`${inputClass} mt-1 h-10`}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </label>
            <Button
              className="mt-2"
              variant="danger"
              disabled={confirm !== 'DELETE'}
              onClick={async () => {
                setLeaving(true);
                await api('/api/v1/me', { method: 'DELETE', json: { confirm: 'DELETE' } });
                await purgeOfflineData();
                router.push('/');
                toast('Your account was deleted.', 'info');
              }}
            >
              Delete my account
            </Button>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}

function clean(p: Preferences): Preferences {
  return Object.fromEntries(
    Object.entries(p).filter(
      ([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0),
    ),
  ) as Preferences;
}
