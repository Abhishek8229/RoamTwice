'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Link2, ShieldCheck, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Field, inputClass } from '@/components/AppShell';
import { Badge, Button, ErrorNote, Switch } from '@/components/ui/primitives';
import { Decisions } from './Decisions';
import { TripLimits } from './TripLimits';
import { toast } from '@/components/ui/Toast';
import { api } from '@/lib/api';
import { inr } from '@/lib/format';
import { useSession } from '@/lib/auth-client';
import QRCode from 'qrcode';
import { canOrganize, type BranchHead, type PresenceEntry, type TripInfo } from '@/lib/trip';

interface PrivateData {
  budgetMinor: number | null;
  currency: string;
  origin: string | null;
  notes: string | null;
  dietary: string | null;
  shareDietary: boolean;
  accessibility: string | null;
  shareAccessible: boolean;
}

/** Members, invitations, private inputs, votes, approvals, finalisation and comments (F04). */
export function GroupPanel({
  tripId,
  info,
  head,
  presence,
}: {
  tripId: string;
  info: TripInfo;
  head: BranchHead;
  presence: PresenceEntry[];
}) {
  const qc = useQueryClient();
  const role = info.me.role;
  const { data: session } = useSession();
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer' | 'organizer'>('editor');
  const [lastInvite, setLastInvite] = useState<string | null>(null);
  const invalidate = () => qc.invalidateQueries({ queryKey: ['trip', tripId] });

  const invite = useMutation({
    mutationFn: () =>
      api<{ url: string }>(`/api/v1/trips/${tripId}/invites`, {
        method: 'POST',
        json: { role: inviteRole, maxUses: 1, expiresInHours: 72 },
      }),
    onSuccess: (r) => {
      setLastInvite(r.url);
      void invalidate();
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  const memberAct = useMutation({
    mutationFn: ({
      id,
      action,
      value,
    }: {
      id: string;
      action: 'role' | 'remove';
      value?: string;
    }) =>
      action === 'remove'
        ? api(`/api/v1/trips/${tripId}/members/${id}`, { method: 'DELETE' })
        : api(`/api/v1/trips/${tripId}/members/${id}`, { method: 'PATCH', json: { role: value } }),
    onSuccess: () => invalidate(),
    onError: (e: Error) => toast(e.message, 'risk'),
  });

  const priv = useQuery({
    queryKey: ['private', tripId],
    queryFn: () => api<{ private: PrivateData | null }>(`/api/v1/trips/${tripId}/me/private`),
  });
  const [form, setForm] = useState<PrivateData>({
    budgetMinor: null,
    currency: 'INR',
    origin: '',
    notes: '',
    dietary: '',
    shareDietary: false,
    accessibility: '',
    shareAccessible: false,
  });
  useEffect(() => {
    if (priv.data?.private)
      setForm({
        ...priv.data.private,
        origin: priv.data.private.origin ?? '',
        notes: priv.data.private.notes ?? '',
        dietary: priv.data.private.dietary ?? '',
        accessibility: priv.data.private.accessibility ?? '',
      });
  }, [priv.data]);
  const savePriv = useMutation({
    mutationFn: () =>
      api(`/api/v1/trips/${tripId}/me/private`, {
        method: 'PUT',
        json: {
          ...form,
          origin: form.origin || null,
          notes: form.notes || null,
          dietary: form.dietary || null,
          accessibility: form.accessibility || null,
        },
      }),
    onSuccess: () => {
      toast('Saved privately. Others only see that you responded.', 'ok');
      void qc.invalidateQueries({ queryKey: ['branch', tripId] });
      void qc.invalidateQueries({ queryKey: ['private', tripId] });
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });

  return (
    <div className="space-y-6 text-sm">
      {info.trip.forkedFromPubId && (
        <section
          aria-label="Re-check this copy"
          className="rounded-2xl border border-warn/40 bg-warn/10 p-3 text-xs"
        >
          <h3 className="font-display text-sm font-semibold">Copied from a public plan</h3>
          <p className="mt-0.5 text-ink-300">Re-check these before you book anything:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-ink-200">
            <li>
              Dates: {head.document.days[0]?.date} to {head.document.days.at(-1)?.date}. Opening
              hours and closures are checked on these dates.
            </li>
            <li>
              Prices: {head.document.charges.filter((c) => c.status === 'estimate').length} of{' '}
              {head.document.charges.length} are estimates copied from someone else’s trip.
            </li>
            <li>
              Checks:{' '}
              {head.evaluation.issues.filter((i) => i.severity === 'hard').length
                ? `${head.evaluation.issues.filter((i) => i.severity === 'hard').length} hard conflict(s) on your dates (see Checks).`
                : 'no hard conflicts on your dates.'}
            </li>
            <li>Your origin and budget: add them below so your own legs and limits count.</li>
          </ul>
        </section>
      )}
      <section aria-labelledby="members-h">
        <h3 id="members-h" className="mb-2 font-display text-base font-semibold">
          Travelers ({info.members.length})
        </h3>
        <ul className="space-y-1.5">
          {info.members.map((m) => {
            const online = presence.some((p) => p.travelerId === m.travelerId);
            return (
              <li key={m.id} className="flex items-center gap-2 rounded-xl bg-white/5 px-3 py-2">
                <span
                  className={`size-2 rounded-full ${online || m.isMe ? 'bg-mint' : 'bg-ink-600'}`}
                  aria-label={online || m.isMe ? 'online' : 'offline'}
                />
                <span className="flex-1 font-medium">
                  {m.name}
                  {m.isMe && ' (you)'}
                </span>
                {m.responded ? <Badge tone="ok">responded</Badge> : <Badge>waiting</Badge>}
                {canOrganize(role) && m.role !== 'owner' && !m.isMe ? (
                  <>
                    <label className="sr-only" htmlFor={`role-${m.id}`}>
                      Role for {m.name}
                    </label>
                    <select
                      id={`role-${m.id}`}
                      value={m.role}
                      onChange={(e) =>
                        memberAct.mutate({ id: m.id, action: 'role', value: e.target.value })
                      }
                      className="h-8 rounded-lg bg-ink-800 px-2 text-xs"
                    >
                      <option value="organizer">organizer</option>
                      <option value="editor">editor</option>
                      <option value="viewer">viewer</option>
                    </select>
                    <button
                      aria-label={`Remove ${m.name}`}
                      className="grid size-8 place-items-center rounded-full text-ink-400 hover:bg-white/10 hover:text-white"
                      onClick={() =>
                        window.confirm(`Remove ${m.name}? They lose access immediately.`) &&
                        memberAct.mutate({ id: m.id, action: 'remove' })
                      }
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </>
                ) : (
                  <Badge>{m.role}</Badge>
                )}
              </li>
            );
          })}
        </ul>
        {canOrganize(role) && !session?.user.isAnonymous && (
          <div className="mt-3 rounded-2xl border border-white/10 p-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex-1">
                <label htmlFor="inv-role" className="text-xs font-semibold text-ink-300">
                  Invite someone as
                </label>
                <select
                  id="inv-role"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as typeof inviteRole)}
                  className="mt-1 h-10 w-full rounded-xl bg-ink-800 px-3"
                >
                  <option value="editor">Editor — can plan and vote</option>
                  <option value="viewer">Viewer — read only</option>
                  <option value="organizer">Organizer — can manage the group</option>
                </select>
              </div>
              <Button
                size="md"
                variant="primary"
                icon={<Link2 className="size-4" />}
                busy={invite.isPending}
                onClick={() => invite.mutate()}
              >
                Create link
              </Button>
            </div>
            {lastInvite && (
              <div className="mt-2 space-y-2 rounded-xl bg-ink-800 p-2">
                <InviteQr link={lastInvite} />
                <div className="flex items-center gap-2">
                  <code className="min-w-0 flex-1 truncate text-xs">{lastInvite}</code>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Copy className="size-3.5" />}
                    onClick={() =>
                      navigator.clipboard
                        .writeText(lastInvite)
                        .then(() => toast('Link copied', 'ok'))
                    }
                  >
                    Copy
                  </Button>
                </div>
              </div>
            )}
            <p className="mt-2 text-xs text-ink-400">
              Links work once and expire in 72 hours. {info.invites.length} active.
            </p>
            {info.invites.length > 0 && (
              <ul className="mt-2 space-y-1">
                {info.invites.map((i) => (
                  <li key={i.id} className="flex items-center justify-between text-xs text-ink-300">
                    <span>
                      {i.role} · {i.uses}/{i.maxUses} used · expires{' '}
                      {new Date(i.expiresAt).toLocaleString('en-IN')}
                    </span>
                    <button
                      className="text-[#ffb3a8] hover:underline"
                      onClick={() =>
                        api(`/api/v1/trips/${tripId}/invites/${i.id}`, { method: 'DELETE' }).then(
                          invalidate,
                        )
                      }
                    >
                      Revoke
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="private-h" className="rounded-2xl border border-white/10 p-3">
        <h3 id="private-h" className="flex items-center gap-2 font-display text-base font-semibold">
          <ShieldCheck className="size-4 text-mint" /> Your private details
        </h3>
        <p className="mt-1 text-xs text-ink-400">
          Only you can see these. The plan uses your ceiling on the server; others see just “a
          traveler’s budget is exceeded”.
        </p>
        {priv.error && <ErrorNote error={priv.error} />}
        <form
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            savePriv.mutate();
          }}
        >
          <Field id="p-budget" label="Most you can spend (₹, everything included)">
            <input
              id="p-budget"
              inputMode="numeric"
              className={inputClass}
              value={form.budgetMinor === null ? '' : String(form.budgetMinor / 100)}
              onChange={(e) =>
                setForm({
                  ...form,
                  budgetMinor: e.target.value
                    ? Math.round(Number(e.target.value.replace(/[^\d.]/g, '')) * 100)
                    : null,
                })
              }
              placeholder="8000"
            />
          </Field>
          {head.evaluation.myBudget && (
            <p
              className={
                head.evaluation.myBudget.spentMinor > head.evaluation.myBudget.ceilingMinor
                  ? 'text-xs font-semibold text-[#ffb3a8]'
                  : 'text-xs text-[#9ff0d4]'
              }
            >
              Your share now: {inr(head.evaluation.myBudget.spentMinor)} of{' '}
              {inr(head.evaluation.myBudget.ceilingMinor)}
            </p>
          )}
          <Field
            id="p-origin"
            label="Where you start (private)"
            hint="Used for your own legs; never shown to others."
          >
            <input
              id="p-origin"
              className={inputClass}
              value={form.origin ?? ''}
              onChange={(e) => setForm({ ...form, origin: e.target.value })}
              maxLength={200}
            />
          </Field>
          <Field id="p-diet" label="Food needs">
            <input
              id="p-diet"
              className={inputClass}
              value={form.dietary ?? ''}
              onChange={(e) => setForm({ ...form, dietary: e.target.value })}
              maxLength={200}
              placeholder="Vegetarian, no peanuts…"
            />
          </Field>
          <Switch
            id="p-diet-share"
            label="Share food needs with the group"
            checked={form.shareDietary}
            onChange={(v) => setForm({ ...form, shareDietary: v })}
          />
          <Field id="p-access" label="Accessibility needs">
            <input
              id="p-access"
              className={inputClass}
              value={form.accessibility ?? ''}
              onChange={(e) => setForm({ ...form, accessibility: e.target.value })}
              maxLength={500}
            />
          </Field>
          <Switch
            id="p-access-share"
            label="Share accessibility needs with the group"
            checked={form.shareAccessible}
            onChange={(v) => setForm({ ...form, shareAccessible: v })}
          />
          <Button type="submit" variant="primary" size="sm" busy={savePriv.isPending}>
            Save privately
          </Button>
        </form>
      </section>

      <TripLimits tripId={tripId} head={head} />

      <Decisions tripId={tripId} info={info} head={head} />
    </div>
  );
}

/** Generate on this device so the private invite token never reaches a third-party QR service. */
function InviteQr({ link }: { link: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const target = canvas.current;
    if (target)
      void QRCode.toCanvas(target, link, { width: 176, margin: 4 }).catch(() => setFailed(true));
  }, [link]);
  return (
    <div className="space-y-1">
      <p className="text-xs text-ink-300">Scan to join, no account needed.</p>
      <canvas ref={canvas} role="img" aria-label="Trip invite QR code" hidden={failed} />
      {failed && <p className="text-xs text-ink-300">QR unavailable. Copy the link instead.</p>}
    </div>
  );
}
