'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { EngineResult, PlanDocument } from '@roamtwice/domain';
import { api } from './api';

export interface TripInfo {
  trip: {
    id: string;
    title: string;
    status: string;
    currency: string;
    zone: string;
    decisionRule: string;
    finalApproverMemberId: string | null;
    finalBranchId: string | null;
    finalRevisionId: string | null;
    lastBranchId: string | null;
    seq: number;
    forkedFromPubId: string | null;
  };
  me: { role: 'owner' | 'organizer' | 'editor' | 'viewer'; travelerId: string; memberId: string };
  members: {
    id: string;
    name: string;
    role: string;
    travelerId: string;
    attendance: string;
    responded: boolean;
    isMe: boolean;
  }[];
  branches: {
    id: string;
    name: string;
    kind: string;
    headRevisionId: string | null;
    headRevision: number | null;
    forkRevisionId: string | null;
  }[];
  invites: { id: string; role: string; uses: number; maxUses: number; expiresAt: string }[];
}

export interface Revision {
  id: string;
  number: number;
  branchId: string;
  parentIds: string[];
  authorId: string;
  message: string;
  createdAt: string;
  docHash: string;
}

export type Evaluation = EngineResult & {
  myBudget: { ceilingMinor: number; currency: string; spentMinor: number } | null;
  budgetsProvided: number;
};

export interface BranchHead {
  branch: { id: string; name: string; kind: string; forkRevisionId: string | null };
  revision: Revision;
  document: PlanDocument;
  evaluation: Evaluation;
  me: { travelerId: string; role: string };
}

export const canEdit = (role?: string) =>
  role === 'owner' || role === 'organizer' || role === 'editor';
export const canOrganize = (role?: string) => role === 'owner' || role === 'organizer';

export function useTrip(tripId: string) {
  return useQuery({
    queryKey: ['trip', tripId],
    queryFn: () => api<TripInfo>(`/api/v1/trips/${tripId}`),
  });
}

export function useBranch(tripId: string, branchId: string | null) {
  return useQuery({
    queryKey: ['branch', tripId, branchId],
    queryFn: () => api<BranchHead>(`/api/v1/trips/${tripId}/branches/${branchId}`),
    enabled: !!branchId,
  });
}

export interface PresenceEntry {
  clientId: string;
  name: string;
  travelerId?: string;
  viewing?: string;
  selection?: string | null;
  /** Where on the trip timeline this member is looking (epoch ms), from 'cursor' messages. */
  timeMs?: number;
  at: number;
}

/**
 * Authenticated live channel. Reconnects with capped backoff and resubscribes with the last
 * sequence number so missed durable events are replayed; ephemeral presence expires on its own.
 */
export function useTripSocket(tripId: string, opts: { onRevoked?: () => void } = {}) {
  const qc = useQueryClient();
  const [presence, setPresence] = useState<Record<string, PresenceEntry>>({});
  const [status, setStatus] = useState<'connecting' | 'live' | 'offline'>('connecting');
  const ws = useRef<WebSocket | null>(null);
  const seq = useRef<number | undefined>(undefined);
  const revoked = useRef(opts.onRevoked);
  revoked.current = opts.onRevoked;
  const seen = useRef(new Set<string>());

  useEffect(() => {
    let attempt = 0;
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const url =
      process.env.NEXT_PUBLIC_WS_URL ??
      (location.port === '3000'
        ? `ws://${location.hostname}:4000/ws`
        : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    const connect = () => {
      setStatus('connecting');
      const s = new WebSocket(url);
      ws.current = s;
      s.onopen = () => {
        attempt = 0;
        setStatus('live');
        s.send(JSON.stringify({ type: 'subscribe', tripId, sinceSeq: seq.current }));
      };
      s.onmessage = (m) => {
        let e: { id: string; name: string; seq?: number; payload: Record<string, unknown> };
        try {
          e = JSON.parse(String(m.data));
        } catch {
          return;
        }
        if (seen.current.has(e.id)) return; // de-duplicate redelivery
        seen.current.add(e.id);
        if (seen.current.size > 2000) seen.current = new Set([...seen.current].slice(-500));
        if (e.seq !== undefined) seq.current = Math.max(seq.current ?? 0, e.seq);
        switch (e.name) {
          case 'subscribed':
            if (seq.current === undefined) seq.current = Number(e.payload.seq ?? 0);
            break;
          case 'revision.committed':
            void qc.invalidateQueries({ queryKey: ['branch', tripId] });
            void qc.invalidateQueries({ queryKey: ['trip', tripId] });
            void qc.invalidateQueries({ queryKey: ['revisions', tripId] });
            break;
          case 'comment.created':
          case 'comment.resolved':
            void qc.invalidateQueries({ queryKey: ['comments', tripId] });
            break;
          case 'vote.cast':
          case 'approval.changed':
            void qc.invalidateQueries({ queryKey: ['votes', tripId] });
            void qc.invalidateQueries({ queryKey: ['approvals', tripId] });
            void qc.invalidateQueries({ queryKey: ['trip', tripId] });
            break;
          case 'expense.recorded':
            void qc.invalidateQueries({ queryKey: ['expenses', tripId] });
            break;
          case 'job.progress':
            void qc.invalidateQueries({ queryKey: ['stress', tripId] });
            break;
          case 'resync.required':
            seq.current = Number(e.payload.seq ?? 0);
            void qc.invalidateQueries();
            break;
          case 'access.revoked':
            revoked.current?.();
            break;
          case 'cursor': {
            const p = e.payload as { clientId?: string; timeMs?: number };
            if (!p.clientId) break;
            setPresence((cur) =>
              cur[p.clientId!]
                ? {
                    ...cur,
                    [p.clientId!]: { ...cur[p.clientId!]!, timeMs: p.timeMs, at: Date.now() },
                  }
                : cur,
            );
            break;
          }
          case 'presence': {
            const p = e.payload as unknown as PresenceEntry & { left?: boolean; kind?: string };
            if (p.kind === 'responded') {
              void qc.invalidateQueries({ queryKey: ['trip', tripId] });
              break;
            }
            setPresence((cur) => {
              const next = { ...cur };
              if (p.left) delete next[p.clientId];
              else if (p.clientId) next[p.clientId] = { ...cur[p.clientId], ...p, at: Date.now() };
              return next;
            });
            break;
          }
        }
      };
      s.onclose = (ev) => {
        setStatus('offline');
        if (closed || ev.code === 4001 || ev.code === 4003) return;
        const delay = Math.min(15_000, 500 * 2 ** attempt++) * (0.7 + Math.random() * 0.6);
        timer = setTimeout(connect, delay);
      };
    };
    connect();
    // Heartbeat keeps idle connections open through load balancers and CDNs (idle timeouts are
    // minutes long) and surfaces a dead socket quickly so the reconnect path runs.
    const heartbeat = setInterval(() => {
      if (ws.current?.readyState === 1) ws.current.send(JSON.stringify({ type: 'ping' }));
    }, 25_000);
    const prune = setInterval(
      () =>
        setPresence((cur) =>
          Object.fromEntries(Object.entries(cur).filter(([, v]) => Date.now() - v.at < 90_000)),
        ),
      15_000,
    );
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      clearInterval(prune);
      clearInterval(heartbeat);
      ws.current?.close();
    };
  }, [tripId, qc]);

  const sendPresence = (p: { branchId?: string; selection?: string | null; viewing?: string }) => {
    if (ws.current?.readyState === 1)
      ws.current.send(JSON.stringify({ type: 'presence', tripId, ...p }));
  };
  const sendCursor = (timeMs: number) => {
    if (ws.current?.readyState === 1)
      ws.current.send(JSON.stringify({ type: 'cursor', tripId, timeMs: Math.round(timeMs) }));
  };
  return { presence: Object.values(presence), status, sendPresence, sendCursor };
}
