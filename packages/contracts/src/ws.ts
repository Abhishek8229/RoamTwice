import { z } from 'zod';

/** Versioned WebSocket envelope (server → client). Room IDs confer no privileges; every subscription is authorised. */
export const WS_PROTOCOL = 'roamtwice.v1';

export const ServerEventName = z.enum([
  'hello',
  'subscribed',
  'presence',
  'cursor',
  'revision.committed',
  'comment.created',
  'comment.resolved',
  'vote.cast',
  'approval.changed',
  'conflict.notice',
  'job.progress',
  'grant.changed',
  'actual.recorded',
  'expense.recorded',
  'access.revoked',
  'resync.required',
  'error',
]);
export type ServerEventName = z.infer<typeof ServerEventName>;

export const ServerEnvelope = z.object({
  v: z.literal(1),
  id: z.string(),
  name: ServerEventName,
  tripId: z.string().optional(),
  branchId: z.string().optional(),
  revision: z.number().int().optional(),
  /** Monotonic per-trip sequence from the outbox; used to detect gaps. */
  seq: z.number().int().optional(),
  at: z.string(),
  payload: z.unknown(),
});
export type ServerEnvelope = z.infer<typeof ServerEnvelope>;

export const ClientMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('subscribe'),
    tripId: z.string().min(1).max(64),
    sinceSeq: z.number().int().nonnegative().optional(),
  }),
  z.object({ type: z.literal('unsubscribe'), tripId: z.string().min(1).max(64) }),
  z.object({
    type: z.literal('presence'),
    tripId: z.string().min(1).max(64),
    branchId: z.string().max(64).optional(),
    selection: z.string().max(120).nullable().optional(),
    viewing: z.string().max(40).optional(),
  }),
  z.object({
    type: z.literal('cursor'),
    tripId: z.string().min(1).max(64),
    lngLat: z.tuple([z.number(), z.number()]).optional(),
    timeMs: z.number().optional(),
  }),
  z.object({ type: z.literal('ping') }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;
