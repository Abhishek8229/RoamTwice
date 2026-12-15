'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Lightbulb, MapPin, MessageSquare, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import {
  DECISION_RULE_LABEL,
  decisionStatus,
  type DecisionRule,
  type DecisionState,
} from '@roamtwice/domain';
import { inputClass } from '@/components/AppShell';
import { Badge, Button, Switch } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api } from '@/lib/api';
import { canEdit, canOrganize, type BranchHead, type TripInfo } from '@/lib/trip';

interface Tally {
  subjectType: string;
  subjectId: string;
  up: number;
  down: number;
  neutral: number;
  stale?: number;
  pending: number;
  mine: number | null;
}
interface CommentItem {
  id: string;
  body: string;
  kind: 'comment' | 'activity' | 'destination';
  authorName: string;
  mine: boolean;
  createdAt: string;
  resolvedAt: string | null;
  anchorEventId: string | null;
}

const STATE_TONE: Record<DecisionState, 'ok' | 'risk' | 'warn' | 'neutral'> = {
  accepted: 'ok',
  rejected: 'risk',
  tie: 'warn',
  pending: 'neutral',
  approver_decides: 'warn',
};
const STATE_LABEL: Record<DecisionState, string> = {
  accepted: 'accepted',
  rejected: 'rejected',
  tie: 'tie',
  pending: 'pending',
  approver_decides: 'approver decides',
};

/**
 * Group decisions (F04): the owner's decision rule and final approver, version-bound branch votes,
 * activity and destination proposals, approvals, finalisation, and comments anchored to stops.
 */
export function Decisions({
  tripId,
  info,
  head,
}: {
  tripId: string;
  info: TripInfo;
  head: BranchHead;
}) {
  const qc = useQueryClient();
  const role = info.me.role;
  const rule = (info.trip.decisionRule as DecisionRule) ?? 'organizer_final';
  const refreshTrip = () => qc.invalidateQueries({ queryKey: ['trip', tripId] });
  const fail = (e: Error) => toast(e.message, 'risk');

  const votes = useQuery({
    queryKey: ['votes', tripId],
    queryFn: () => api<{ eligibleVoters: number; items: Tally[] }>(`/api/v1/trips/${tripId}/votes`),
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
          createdAt: string;
        }[];
      }>(`/api/v1/trips/${tripId}/approvals`),
  });
  const comments = useQuery({
    queryKey: ['comments', tripId],
    queryFn: () => api<{ items: CommentItem[] }>(`/api/v1/trips/${tripId}/comments`),
  });
  const eligible = votes.data?.eligibleVoters ?? 0;
  const tallyOf = (subjectId: string) => votes.data?.items.find((v) => v.subjectId === subjectId);

  const settings = useMutation({
    mutationFn: (patch: { decisionRule?: DecisionRule; finalApproverMemberId?: string | null }) =>
      api(`/api/v1/trips/${tripId}`, { method: 'PATCH', json: patch }),
    onSuccess: () => {
      toast('Decision settings saved.', 'ok');
      void refreshTrip();
    },
    onError: fail,
  });
  const vote = useMutation({
    mutationFn: (v: {
      subjectType: 'branch' | 'activity' | 'destination';
      subjectId: string;
      revisionId?: string;
      value: number;
    }) =>
      api(`/api/v1/trips/${tripId}/votes`, {
        method: 'POST',
        json: {
          ...v,
          // Activity suggestions are stored as "proposal" votes.
          subjectType: v.subjectType === 'activity' ? 'proposal' : v.subjectType,
        },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['votes', tripId] }),
    onError: (e: Error) => {
      fail(e);
      void refreshTrip();
    },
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
    onError: fail,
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
      void refreshTrip();
    },
    onError: fail,
  });

  const [proposal, setProposal] = useState('');
  const [proposalKind, setProposalKind] = useState<'activity' | 'destination'>('activity');
  const [comment, setComment] = useState('');
  const [anchor, setAnchor] = useState('');
  const post = useMutation({
    mutationFn: (c: { body: string; kind: CommentItem['kind']; anchorEventId?: string }) =>
      api(`/api/v1/trips/${tripId}/comments`, {
        method: 'POST',
        json: { ...c, branchId: head.branch.id },
      }),
    onSuccess: (_r, c) => {
      if (c.kind === 'comment') {
        setComment('');
        setAnchor('');
      } else setProposal('');
      void qc.invalidateQueries({ queryKey: ['comments', tripId] });
    },
    onError: fail,
  });
  const resolve = (id: string) =>
    api(`/api/v1/trips/${tripId}/comments/${id}/resolve`, { method: 'POST' })
      .then(() => qc.invalidateQueries({ queryKey: ['comments', tripId] }))
      .catch(fail);

  const organizers = info.members.filter((m) => m.role === 'owner' || m.role === 'organizer');
  const approver = info.members.find((m) => m.id === info.trip.finalApproverMemberId);
  const iAmApprover = approver ? approver.isMe : canOrganize(role);
  const currentApprovals =
    approvals.data?.items.filter(
      (a) => a.branchId === head.branch.id && a.revisionId === head.revision.id && a.valid,
    ) ?? [];
  const history = (approvals.data?.items ?? []).filter((a) => a.branchId === head.branch.id);
  const hard = head.evaluation.issues.filter((i) => i.severity === 'hard').length;
  const events = head.document.events.filter((e) => e.kind !== 'rest');
  const eventTitle = (id: string | null) => events.find((e) => e.id === id)?.title;
  const all = comments.data?.items ?? [];
  const proposals = all.filter((c) => c.kind === 'activity' || c.kind === 'destination');
  const discussion = all.filter((c) => c.kind === 'comment');

  return (
    <>
      <section aria-labelledby="decide-h" className="space-y-3">
        <h3 id="decide-h" className="font-display text-base font-semibold">
          Decide together
        </h3>
        <div className="rounded-2xl bg-white/5 p-3 text-xs text-ink-300">
          <p>
            <strong className="text-white">Rule:</strong> {DECISION_RULE_LABEL[rule]}.
          </p>
          <p className="mt-0.5">
            <strong className="text-white">Final approver:</strong>{' '}
            {approver ? approver.name : 'any organizer'}. Votes and approvals are tied to the
            revision they were cast on.
          </p>
          {role === 'owner' && (
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <label className="text-xs font-semibold text-ink-300">
                Decision rule
                <select
                  className="mt-1 h-10 w-full rounded-xl bg-ink-800 px-2 text-sm text-white"
                  value={rule}
                  onChange={(e) =>
                    settings.mutate({ decisionRule: e.target.value as DecisionRule })
                  }
                >
                  <option value="organizer_final">Final approver decides</option>
                  <option value="majority_then_organizer">Majority, ties to approver</option>
                  <option value="unanimous">Unanimous</option>
                </select>
              </label>
              <label className="text-xs font-semibold text-ink-300">
                Final approver
                <select
                  className="mt-1 h-10 w-full rounded-xl bg-ink-800 px-2 text-sm text-white"
                  value={info.trip.finalApproverMemberId ?? ''}
                  onChange={(e) =>
                    settings.mutate({ finalApproverMemberId: e.target.value || null })
                  }
                >
                  <option value="">Any organizer</option>
                  {organizers.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                      {m.isMe ? ' (you)' : ''}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>

        <div>
          <h4 className="text-xs font-bold uppercase tracking-wider text-ink-400">
            Which version?
          </h4>
          <ul className="mt-1 space-y-2">
            {info.branches.map((b) => {
              const t = tallyOf(b.id);
              return (
                <li
                  key={b.id}
                  className={`rounded-xl p-2.5 ${b.id === head.branch.id ? 'bg-white/10 ring-1 ring-saffron/40' : 'bg-white/5'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 font-medium">
                      {b.name}{' '}
                      <span className="text-xs text-ink-400">
                        rev {b.headRevision ?? '–'}
                        {b.id === head.branch.id && ' · open now'}
                        {info.trip.finalBranchId === b.id && ' · final'}
                      </span>
                    </span>
                    {b.headRevisionId && (
                      <VoteButtons
                        disabled={!canEdit(role)}
                        t={t}
                        label={b.name}
                        onVote={(value) =>
                          vote.mutate({
                            subjectType: 'branch',
                            subjectId: b.id,
                            revisionId: b.headRevisionId!,
                            value,
                          })
                        }
                      />
                    )}
                  </div>
                  <Status t={t} rule={rule} eligible={eligible} />
                </li>
              );
            })}
          </ul>
        </div>

        <div className="rounded-2xl bg-white/5 p-3">
          {canEdit(role) && (
            <Button
              size="sm"
              variant="primary"
              icon={<Check className="size-4" />}
              busy={approve.isPending}
              onClick={() => approve.mutate()}
            >
              Approve revision {head.revision.number}
            </Button>
          )}
          <p className="mt-2 text-xs text-ink-300">
            Approved revision {head.revision.number}:{' '}
            {currentApprovals.map((a) => a.name).join(', ') || 'nobody yet'}
          </p>
          {history.some((a) => !a.valid) && (
            <details className="mt-1 text-xs text-ink-400">
              <summary className="cursor-pointer">Approval history</summary>
              <ul className="mt-1 space-y-0.5">
                {history.map((a) => (
                  <li key={a.id}>
                    {a.name} · {new Date(a.createdAt).toLocaleString('en-IN')} ·{' '}
                    {a.valid ? 'counts' : (a.reason ?? 'no longer counts')}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {iAmApprover && (
            <div className="mt-3 space-y-2">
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
        </div>
      </section>

      <section aria-labelledby="proposals-h">
        <h3 id="proposals-h" className="mb-2 font-display text-base font-semibold">
          Suggestions
        </h3>
        {proposals.length === 0 && (
          <p className="text-xs text-ink-400">
            No suggestions yet. Propose a stop or a different destination and let the group vote.
          </p>
        )}
        <ul className="space-y-2">
          {proposals.map((p) => {
            const t = tallyOf(p.id);
            return (
              <li
                key={p.id}
                className={`rounded-xl bg-white/5 p-2.5 ${p.resolvedAt ? 'opacity-60' : ''}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="flex items-center gap-1.5 text-xs font-semibold text-ink-300">
                      {p.kind === 'destination' ? (
                        <MapPin className="size-3.5" aria-hidden />
                      ) : (
                        <Lightbulb className="size-3.5" aria-hidden />
                      )}
                      {p.kind === 'destination' ? 'Destination' : 'Activity'} · {p.authorName}
                      {p.resolvedAt && ' · closed'}
                    </p>
                    <p className="mt-0.5 whitespace-pre-wrap">{p.body}</p>
                  </div>
                  {!p.resolvedAt && (
                    <VoteButtons
                      disabled={!canEdit(role)}
                      t={t}
                      label={p.body}
                      onVote={(value) =>
                        vote.mutate({ subjectType: p.kind as 'activity', subjectId: p.id, value })
                      }
                    />
                  )}
                </div>
                <Status t={t} rule={rule} eligible={eligible} />
                {!p.resolvedAt && iAmApprover && (
                  <button
                    className="mt-1 text-xs text-saffron hover:underline"
                    onClick={() => resolve(p.id)}
                  >
                    Close suggestion
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {canEdit(role) && (
          <form
            className="mt-2 flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (proposal.trim()) post.mutate({ body: proposal.trim(), kind: proposalKind });
            }}
          >
            <label htmlFor="prop-kind" className="sr-only">
              Suggestion type
            </label>
            <select
              id="prop-kind"
              value={proposalKind}
              onChange={(e) => setProposalKind(e.target.value as typeof proposalKind)}
              className="h-11 rounded-xl bg-ink-800 px-2 text-sm"
            >
              <option value="activity">Activity</option>
              <option value="destination">Destination</option>
            </select>
            <label htmlFor="prop" className="sr-only">
              Your suggestion
            </label>
            <input
              id="prop"
              className={`${inputClass} min-w-0 flex-1`}
              value={proposal}
              onChange={(e) => setProposal(e.target.value)}
              placeholder={
                proposalKind === 'destination' ? 'Udaipur instead of Jaipur' : 'Sunset at Nahargarh'
              }
              maxLength={500}
            />
            <Button type="submit" variant="secondary" busy={post.isPending}>
              Suggest
            </Button>
          </form>
        )}
      </section>

      <section aria-labelledby="comments-h">
        <h3 id="comments-h" className="mb-2 font-display text-base font-semibold">
          Discussion
        </h3>
        <ul className="space-y-2">
          {discussion.map((c) => (
            <li
              key={c.id}
              className={`rounded-xl bg-white/5 p-2.5 ${c.resolvedAt ? 'opacity-60' : ''}`}
            >
              <p className="text-xs font-semibold text-ink-300">
                {c.authorName} · {new Date(c.createdAt).toLocaleString('en-IN')}
                {c.resolvedAt && ' · resolved'}
              </p>
              {c.anchorEventId && (
                <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-saffron">
                  <MessageSquare className="size-3" aria-hidden />
                  on {eventTitle(c.anchorEventId) ?? 'a stop no longer in this plan'}
                </p>
              )}
              <p className="mt-0.5 whitespace-pre-wrap">{c.body}</p>
              {!c.resolvedAt && canEdit(role) && (
                <button
                  className="mt-1 text-xs text-saffron hover:underline"
                  onClick={() => resolve(c.id)}
                >
                  Mark resolved
                </button>
              )}
            </li>
          ))}
        </ul>
        {canEdit(role) && (
          <form
            className="mt-2 space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (comment.trim())
                post.mutate({
                  body: comment.trim(),
                  kind: 'comment',
                  anchorEventId: anchor || undefined,
                });
            }}
          >
            <label htmlFor="cmt-anchor" className="text-xs font-semibold text-ink-300">
              About
              <select
                id="cmt-anchor"
                value={anchor}
                onChange={(e) => setAnchor(e.target.value)}
                className="mt-1 h-10 w-full rounded-xl bg-ink-800 px-2 text-sm text-white"
              >
                <option value="">The whole plan</option>
                {events.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.title}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex gap-2">
              <label htmlFor="cmt" className="sr-only">
                Add a comment
              </label>
              <input
                id="cmt"
                className={inputClass}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Ask a question, flag a problem…"
                maxLength={4000}
              />
              <Button type="submit" variant="secondary" busy={post.isPending}>
                Post
              </Button>
            </div>
          </form>
        )}
      </section>
    </>
  );
}

function VoteButtons({
  t,
  label,
  disabled,
  onVote,
}: {
  t: Tally | undefined;
  label: string;
  disabled: boolean;
  onVote: (v: number) => void;
}) {
  return (
    <span className="flex shrink-0 gap-1">
      <Button
        size="sm"
        variant={t?.mine === 1 ? 'light' : 'secondary'}
        icon={<ThumbsUp className="size-4" />}
        aria-label={`Vote for ${label} (${t?.up ?? 0})`}
        aria-pressed={t?.mine === 1}
        disabled={disabled}
        onClick={() => onVote(1)}
      >
        {t?.up ?? 0}
      </Button>
      <Button
        size="sm"
        variant={t?.mine === -1 ? 'light' : 'secondary'}
        icon={<ThumbsDown className="size-4" />}
        aria-label={`Vote against ${label} (${t?.down ?? 0})`}
        aria-pressed={t?.mine === -1}
        disabled={disabled}
        onClick={() => onVote(-1)}
      >
        {t?.down ?? 0}
      </Button>
    </span>
  );
}

function Status({
  t,
  rule,
  eligible,
}: {
  t: Tally | undefined;
  rule: DecisionRule;
  eligible: number;
}) {
  const s = decisionStatus(rule, t ?? { up: 0, down: 0, neutral: 0 }, eligible);
  return (
    <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-300">
      <Badge tone={STATE_TONE[s.state]}>{STATE_LABEL[s.state]}</Badge>
      <span>{s.text}</span>
      {!!t?.stale && (
        <span className="text-ink-400">
          {t.stale} earlier vote{t.stale > 1 ? 's' : ''} no longer count: the plan changed.
        </span>
      )}
    </p>
  );
}
