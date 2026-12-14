'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Link2, ShieldCheck, ThumbsDown, ThumbsUp, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Field, inputClass } from '@/components/AppShell';
import { Badge, Button, ErrorNote, Switch } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api } from '@/lib/api';
import { inr } from '@/lib/format';
import {
  canEdit,
  canOrganize,
  type BranchHead,
  type PresenceEntry,
  type TripInfo,
} from '@/lib/trip';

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

  const votes = useQuery({
    queryKey: ['votes', tripId],
    queryFn: () =>
      api<{
        eligibleVoters: number;
        items: {
          subjectType: string;
          subjectId: string;
          up: number;
          down: number;
          pending: number;
          mine: number | null;
        }[];
      }>(`/api/v1/trips/${tripId}/votes`),
  });
  const approvals = useQuery({
    queryKey: ['approvals', tripId],
    queryFn: () =>
      api<{
        items: {
          id: string;
          branchId: string;
          revisionId: string;
          name: string;
          valid: boolean;
          reason: string | null;
        }[];
      }>(`/api/v1/trips/${tripId}/approvals`),
  });
  const vote = useMutation({
    mutationFn: (value: number) =>
      api(`/api/v1/trips/${tripId}/votes`, {
        method: 'POST',
        json: {
          subjectType: 'branch',
          subjectId: head.branch.id,
          revisionId: head.revision.id,
          value,
        },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['votes', tripId] }),
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  const approve = useMutation({
    mutationFn: () =>
      api(`/api/v1/trips/${tripId}/approvals`, {
        method: 'POST',
        json: { branchId: head.branch.id, revisionId: head.revision.id },
      }),
    onSuccess: () => {
      toast(
        `You approved revision ${head.revision.number}. Any later change will need re-approval.`,
        'ok',
      );
      void qc.invalidateQueries({ queryKey: ['approvals', tripId] });
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  const [ack, setAck] = useState(false);
  const finalize = useMutation({
    mutationFn: () =>
      api<{ unresolvedRisks: number }>(`/api/v1/trips/${tripId}/finalize`, {
        method: 'POST',
        json: { branchId: head.branch.id, revisionId: head.revision.id, acknowledgeRisks: ack },
      }),
    onSuccess: (r) => {
      toast(
        `Plan finalised at revision ${head.revision.number}${r.unresolvedRisks ? ` with ${r.unresolvedRisks} open risk(s) noted` : ''}.`,
        'ok',
      );
      void invalidate();
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });

  const comments = useQuery({
    queryKey: ['comments', tripId],
    queryFn: () =>
      api<{
        items: {
          id: string;
          body: string;
          authorName: string;
          mine: boolean;
          createdAt: string;
          resolvedAt: string | null;
          anchorEventId: string | null;
        }[];
      }>(`/api/v1/trips/${tripId}/comments`),
  });
  const [comment, setComment] = useState('');
  const postComment = useMutation({
    mutationFn: () =>
      api(`/api/v1/trips/${tripId}/comments`, {
        method: 'POST',
        json: { body: comment, branchId: head.branch.id },
      }),
    onSuccess: () => {
      setComment('');
      void qc.invalidateQueries({ queryKey: ['comments', tripId] });
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });

  const myVote = votes.data?.items.find((v) => v.subjectId === head.branch.id);
  const currentApprovals =
    approvals.data?.items.filter(
      (a) => a.branchId === head.branch.id && a.revisionId === head.revision.id && a.valid,
    ) ?? [];
  const hard = head.evaluation.issues.filter((i) => i.severity === 'hard').length;

  return (
    <div className="space-y-6 text-sm">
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
        {canOrganize(role) && (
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
              <div className="mt-2 flex items-center gap-2 rounded-xl bg-ink-800 p-2">
                <code className="min-w-0 flex-1 truncate text-xs">{lastInvite}</code>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Copy className="size-3.5" />}
                  onClick={() =>
                    navigator.clipboard.writeText(lastInvite).then(() => toast('Link copied', 'ok'))
                  }
                >
                  Copy
                </Button>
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

      <section aria-labelledby="decide-h">
        <h3 id="decide-h" className="mb-2 font-display text-base font-semibold">
          Decide together
        </h3>
        <p className="text-xs text-ink-400">
          Votes and approvals are tied to revision {head.revision.number}. Rule:{' '}
          {info.trip.decisionRule.replace(/_/g, ' ')}.
        </p>
        {canEdit(role) && (
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={myVote?.mine === 1 ? 'light' : 'secondary'}
              icon={<ThumbsUp className="size-4" />}
              onClick={() => vote.mutate(1)}
              aria-pressed={myVote?.mine === 1}
            >
              {myVote?.up ?? 0}
            </Button>
            <Button
              size="sm"
              variant={myVote?.mine === -1 ? 'light' : 'secondary'}
              icon={<ThumbsDown className="size-4" />}
              onClick={() => vote.mutate(-1)}
              aria-pressed={myVote?.mine === -1}
            >
              {myVote?.down ?? 0}
            </Button>
            <span className="self-center text-xs text-ink-400">
              {myVote
                ? `${myVote.pending} not voted`
                : `${votes.data?.eligibleVoters ?? 0} can vote`}
            </span>
            <Button
              size="sm"
              variant="primary"
              icon={<Check className="size-4" />}
              busy={approve.isPending}
              onClick={() => approve.mutate()}
            >
              Approve revision {head.revision.number}
            </Button>
          </div>
        )}
        <p className="mt-2 text-xs text-ink-300">
          Approved by: {currentApprovals.map((a) => a.name).join(', ') || 'nobody yet'}
        </p>
        {canOrganize(role) && (
          <div className="mt-3 rounded-2xl bg-white/5 p-3">
            {hard > 0 && (
              <Switch
                id="ack"
                label={`Finalise despite ${hard} hard conflict(s)`}
                description="The risks stay visible on the plan."
                checked={ack}
                onChange={setAck}
              />
            )}
            <Button
              size="sm"
              variant="light"
              busy={finalize.isPending}
              disabled={hard > 0 && !ack}
              onClick={() => finalize.mutate()}
            >
              {info.trip.finalRevisionId === head.revision.id
                ? 'Finalised ✓'
                : `Finalise revision ${head.revision.number}`}
            </Button>
          </div>
        )}
      </section>

      <section aria-labelledby="comments-h">
        <h3 id="comments-h" className="mb-2 font-display text-base font-semibold">
          Discussion
        </h3>
        <ul className="space-y-2">
          {comments.data?.items.map((c) => (
            <li
              key={c.id}
              className={`rounded-xl bg-white/5 p-2.5 ${c.resolvedAt ? 'opacity-60' : ''}`}
            >
              <p className="text-xs font-semibold text-ink-300">
                {c.authorName} · {new Date(c.createdAt).toLocaleString('en-IN')}
                {c.resolvedAt && ' · resolved'}
              </p>
              <p className="mt-0.5 whitespace-pre-wrap">{c.body}</p>
              {!c.resolvedAt && canEdit(role) && (
                <button
                  className="mt-1 text-xs text-saffron hover:underline"
                  onClick={() =>
                    api(`/api/v1/trips/${tripId}/comments/${c.id}/resolve`, {
                      method: 'POST',
                    }).then(() => qc.invalidateQueries({ queryKey: ['comments', tripId] }))
                  }
                >
                  Mark resolved
                </button>
              )}
            </li>
          ))}
        </ul>
        {canEdit(role) && (
          <form
            className="mt-2 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (comment.trim()) postComment.mutate();
            }}
          >
            <label htmlFor="cmt" className="sr-only">
              Add a comment
            </label>
            <input
              id="cmt"
              className={inputClass}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Suggest a stop, ask a question…"
              maxLength={4000}
            />
            <Button type="submit" variant="secondary" busy={postComment.isPending}>
              Post
            </Button>
          </form>
        )}
      </section>
    </div>
  );
}
