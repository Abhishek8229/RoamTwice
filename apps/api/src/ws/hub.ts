import type { WebSocket } from 'ws';
import type { Redis } from 'ioredis';
import { ClientMessage, type ServerEnvelope } from '@roamtwice/contracts';
import type { Db } from '@roamtwice/db';
import { randomUUID } from 'node:crypto';
import { wsConnections } from '../lib/metrics';
import { toEnvelope } from '../services/outbox';

interface Client {
  readonly id: string;
  readonly userId: string;
  readonly name: string;
  readonly socket: WebSocket;
  /** Auth session behind this socket; revoked or expired sessions close it. */
  readonly sessionId?: string;
  readonly trips: Map<string, { travelerId: string; role: string }>;
  lastPointer: number;
  msgWindowStart: number;
  msgCount: number;
}

const MAX_CATCHUP = 500;

/**
 * Authorised real-time fan-out. Every subscription checks membership; room IDs confer nothing.
 * Durable events come from the outbox via Redis; presence/cursors are ephemeral and never persisted.
 */
export function createHub(
  db: Db,
  sub: Redis,
  pub: Redis,
  log: { warn: (o: object, m: string) => void },
) {
  const clients = new Map<string, Client>();
  const rooms = new Map<string, Set<string>>();
  const instance = randomUUID().slice(0, 8);

  const send = (c: Client, e: ServerEnvelope) => {
    if (c.socket.readyState === 1) c.socket.send(JSON.stringify(e));
  };
  const envelope = (
    name: ServerEnvelope['name'],
    payload: unknown,
    tripId?: string,
  ): ServerEnvelope => ({
    v: 1,
    id: `eph-${randomUUID()}`,
    name,
    tripId,
    at: new Date().toISOString(),
    payload,
  });

  sub
    .psubscribe('trip:*', 'ephemeral:*')
    .catch((err) => log.warn({ err: err.message }, 'redis psubscribe failed'));
  sub.on('pmessage', (_pattern, channel, message) => {
    const [kind, tripId] = channel.split(':') as [string, string];
    const members = rooms.get(tripId);
    if (!members) return;
    let parsed: ServerEnvelope & { origin?: string; exceptClient?: string };
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (kind === 'ephemeral' && parsed.origin === instance && parsed.exceptClient === undefined)
      return;
    for (const cid of members) {
      const c = clients.get(cid);
      if (!c || cid === parsed.exceptClient) continue;
      if (parsed.name === 'access.revoked') {
        const p = parsed.payload as { userId?: string };
        if (p.userId === c.userId) {
          void recheck(c, tripId);
        }
      }
      const { origin: _o, exceptClient: _e, ...env } = parsed;
      send(c, env as ServerEnvelope);
    }
  });

  async function recheck(c: Client, tripId: string) {
    const m = await db.tripMember.findFirst({
      where: { tripId, userId: c.userId, removedAt: null, trip: { deletedAt: null } },
    });
    if (!m) {
      leave(c, tripId);
      send(c, envelope('access.revoked', { tripId }, tripId));
    } else c.trips.set(tripId, { travelerId: m.travelerId, role: m.role });
  }

  function leave(c: Client, tripId: string) {
    c.trips.delete(tripId);
    rooms.get(tripId)?.delete(c.id);
    void pub.publish(
      `ephemeral:${tripId}`,
      JSON.stringify({
        ...envelope('presence', { clientId: c.id, left: true }, tripId),
        origin: instance,
        exceptClient: c.id,
      }),
    );
  }

  async function onMessage(c: Client, raw: string) {
    const now = Date.now();
    if (now - c.msgWindowStart > 10_000) {
      c.msgWindowStart = now;
      c.msgCount = 0;
    }
    if (++c.msgCount > 200) {
      send(c, envelope('error', { code: 'rate_limited', message: 'Too many messages' }));
      return;
    }
    let msg: ClientMessage;
    try {
      msg = ClientMessage.parse(JSON.parse(raw));
    } catch {
      send(c, envelope('error', { code: 'bad_request', message: 'Invalid message' }));
      return;
    }
    if (msg.type === 'ping') return send(c, envelope('hello', { pong: true }));
    if (msg.type === 'subscribe') {
      const m = await db.tripMember
        .findFirst({
          where: {
            tripId: msg.tripId,
            userId: c.userId,
            removedAt: null,
            trip: { deletedAt: null },
          },
        })
        .catch(() => null);
      if (!m)
        return send(
          c,
          envelope('error', { code: 'not_found', message: 'Trip not found', tripId: msg.tripId }),
        );
      c.trips.set(msg.tripId, { travelerId: m.travelerId, role: m.role });
      if (!rooms.has(msg.tripId)) rooms.set(msg.tripId, new Set());
      rooms.get(msg.tripId)!.add(c.id);
      const trip = await db.trip.findUnique({ where: { id: msg.tripId }, select: { seq: true } });
      const current = trip?.seq ?? 0;
      send(c, envelope('subscribed', { tripId: msg.tripId, seq: current }, msg.tripId));
      if (msg.sinceSeq !== undefined && msg.sinceSeq < current) {
        if (current - msg.sinceSeq > MAX_CATCHUP) {
          send(c, envelope('resync.required', { tripId: msg.tripId, seq: current }, msg.tripId));
        } else {
          const missed = await db.outboxEvent.findMany({
            where: { tripId: msg.tripId, seq: { gt: msg.sinceSeq } },
            orderBy: { seq: 'asc' },
          });
          for (const row of missed) send(c, toEnvelope(row));
        }
      }
      void pub.publish(
        `ephemeral:${msg.tripId}`,
        JSON.stringify({
          ...envelope(
            'presence',
            { clientId: c.id, name: c.name, travelerId: m.travelerId, joined: true },
            msg.tripId,
          ),
          origin: instance,
          exceptClient: c.id,
        }),
      );
      return;
    }
    if (msg.type === 'unsubscribe') return leave(c, msg.tripId);
    const sub = c.trips.get(msg.tripId);
    if (!sub) return send(c, envelope('error', { code: 'forbidden', message: 'Not subscribed' }));
    if (msg.type === 'cursor') {
      if (now - c.lastPointer < 50) return; // coalesce high-frequency pointers (≤20/s)
      c.lastPointer = now;
    }
    const payload =
      msg.type === 'presence'
        ? {
            clientId: c.id,
            name: c.name,
            travelerId: sub.travelerId,
            branchId: msg.branchId,
            selection: msg.selection,
            viewing: msg.viewing,
          }
        : {
            clientId: c.id,
            name: c.name,
            travelerId: sub.travelerId,
            lngLat: msg.lngLat,
            timeMs: msg.timeMs,
          };
    void pub.publish(
      `ephemeral:${msg.tripId}`,
      JSON.stringify({
        ...envelope(msg.type, payload, msg.tripId),
        origin: instance,
        exceptClient: c.id,
      }),
    );
  }

  return {
    attach(
      socket: WebSocket,
      user: { id: string; name: string },
      early: readonly string[] = [],
      session?: { id: string; expiresAt: Date },
    ) {
      const c: Client = {
        id: randomUUID(),
        userId: user.id,
        name: user.name,
        socket,
        sessionId: session?.id,
        trips: new Map(),
        lastPointer: 0,
        msgWindowStart: Date.now(),
        msgCount: 0,
      };
      clients.set(c.id, c);
      wsConnections.inc();
      // An open socket must not outlive its session.
      const ttl = session ? session.expiresAt.getTime() - Date.now() : null;
      const expiry =
        ttl !== null
          ? setTimeout(
              () => c.socket.close(4001, 'session ended'),
              Math.max(0, Math.min(ttl, 2 ** 31 - 1)),
            )
          : null;
      send(c, envelope('hello', { clientId: c.id, protocol: 'roamtwice.v1' }));
      // Process buffered messages in order, then live ones, one at a time.
      let chain = Promise.resolve();
      const enqueue = (raw: string) => {
        chain = chain
          .then(() => onMessage(c, raw))
          .catch((err) => log.warn({ err: (err as Error).message }, 'ws message failed'));
      };
      for (const raw of early) enqueue(raw);
      socket.on('message', (data) => enqueue(String(data)));
      socket.on('close', () => {
        if (expiry) clearTimeout(expiry);
        for (const t of [...c.trips.keys()]) leave(c, t);
        clients.delete(c.id);
        wsConnections.dec();
      });
      return c.id;
    },
    /** Immediately drop a user's subscriptions to a trip (removal, role change). */
    revokeUser(tripId: string, userId: string) {
      for (const cid of rooms.get(tripId) ?? []) {
        const c = clients.get(cid);
        if (c?.userId === userId) {
          leave(c, tripId);
          send(c, envelope('access.revoked', { tripId }, tripId));
        }
      }
    },
    /** Close sockets of a signed-out or deleted user. */
    disconnectUser(userId: string) {
      for (const c of clients.values())
        if (c.userId === userId) c.socket.close(4001, 'session ended');
    },
    async recheckAll() {
      // Sessions revoked elsewhere (another device, an admin, password reset) close their sockets.
      const tracked = [...clients.values()].filter((c) => c.sessionId);
      if (tracked.length) {
        const alive = new Set(
          (
            await db.session.findMany({
              where: {
                id: { in: tracked.map((c) => c.sessionId!) },
                expiresAt: { gt: new Date() },
              },
              select: { id: true },
            })
          ).map((s) => s.id),
        );
        for (const c of tracked)
          if (!alive.has(c.sessionId!)) c.socket.close(4001, 'session ended');
      }
      for (const c of clients.values()) for (const t of [...c.trips.keys()]) await recheck(c, t);
    },
    closeAll() {
      for (const c of clients.values()) c.socket.close(1001, 'server shutting down');
    },
    size: () => clients.size,
  };
}
export type Hub = ReturnType<typeof createHub>;
