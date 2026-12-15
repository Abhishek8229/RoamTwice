'use client';

import { openDB, type IDBPDatabase } from 'idb';
import { api, ApiError } from './api';

/**
 * Offline store (F10). Scoped by account and trip; only data the member was allowed to see.
 * Commands carry client IDs so replays are idempotent on the server. Rejected commands stay
 * visible until the traveler dismisses them. Everything is purged on sign-out or observed revocation.
 */
export interface QueuedCommand {
  clientId: string;
  userId: string;
  tripId: string;
  type: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'rejected';
  reason?: string;
  createdAt: number;
}

export interface OfflinePack {
  packVersion: number;
  generatedAt: string;
  userId: string;
  tripId: string;
  title: string;
  status: string;
  seq: number;
  branchId: string;
  revision: { id: string; number: number; createdAt: string };
  me: { travelerId: string; role: string };
  document: import('@roamtwice/domain').PlanDocument;
  evaluation: import('./trip').Evaluation;
  actuals: {
    /** Server id (absent in packs saved before corrections were supported). */
    id?: string;
    clientId: string;
    travelerId: string;
    type: string;
    eventId: string | null;
    observedAt: string;
    source: string;
    payload: Record<string, unknown>;
  }[];
  checklist: {
    clientId: string;
    label: string;
    kind: string;
    doneAt: string | null;
    dueAt: string | null;
  }[];
  contacts: { travelerId: string; name: string }[];
  weather?: {
    mode: 'live' | 'fixture' | 'disabled';
    days: {
      date: string;
      summary: string;
      rainProbability: number | null;
      tMaxC: number | null;
      tMinC: number | null;
      label: 'provider_reported' | 'simulated' | 'unknown';
      source: string;
      retrievedAt: string;
    }[];
  } | null;
  purgeAfter: string;
  savedAt?: number;
}

let dbp: Promise<IDBPDatabase> | null = null;
function db() {
  dbp ??= openDB('roamtwice', 1, {
    upgrade(d) {
      d.createObjectStore('packs');
      const q = d.createObjectStore('queue', { keyPath: 'clientId' });
      q.createIndex('trip', ['userId', 'tripId']);
    },
  });
  return dbp;
}

const packKey = (userId: string, tripId: string) => `${userId}:${tripId}`;

export async function savePack(pack: OfflinePack) {
  await (
    await db()
  ).put('packs', { ...pack, savedAt: Date.now() }, packKey(pack.userId, pack.tripId));
}

export async function loadPack(userId: string, tripId: string): Promise<OfflinePack | undefined> {
  const p = (await (await db()).get('packs', packKey(userId, tripId))) as OfflinePack | undefined;
  if (p && Date.parse(p.purgeAfter) < Date.now()) {
    await purgeTrip(userId, tripId);
    return undefined;
  }
  return p;
}

export async function enqueue(cmd: Omit<QueuedCommand, 'status' | 'createdAt'>) {
  await (await db()).put('queue', { ...cmd, status: 'pending', createdAt: Date.now() });
}

export async function queued(userId: string, tripId: string): Promise<QueuedCommand[]> {
  const all = (await (
    await db()
  ).getAllFromIndex('queue', 'trip', [userId, tripId])) as QueuedCommand[];
  return all.sort((a, b) => a.createdAt - b.createdAt);
}

export async function dismiss(clientId: string) {
  await (await db()).delete('queue', clientId);
}

export async function purgeTrip(userId: string, tripId: string) {
  const d = await db();
  await d.delete('packs', packKey(userId, tripId));
  for (const c of await queued(userId, tripId)) await d.delete('queue', c.clientId);
}

/**
 * The account whose packs this device holds, so Travel Mode can reopen while offline (when the
 * session cannot be checked). Only an opaque user ID is stored; it is cleared with the packs.
 */
const DEVICE_USER = 'roamtwice-offline-user';
export function rememberOfflineUser(userId: string) {
  try {
    localStorage.setItem(DEVICE_USER, userId);
  } catch {
    /* storage unavailable */
  }
}
export function offlineUser(): string | null {
  try {
    return localStorage.getItem(DEVICE_USER);
  } catch {
    return null;
  }
}

export async function purgeOfflineData() {
  try {
    localStorage.removeItem(DEVICE_USER);
  } catch {
    /* storage unavailable */
  }
  try {
    const d = await db();
    await d.clear('packs');
    await d.clear('queue');
  } catch {
    /* IndexedDB unavailable */
  }
  if ('caches' in window)
    for (const k of await caches.keys())
      if (k.startsWith('roamtwice-pages')) await caches.delete(k);
}

export interface SyncResult {
  applied: number;
  duplicate: number;
  rejected: number;
  offline: boolean;
  revoked: boolean;
}

/** Replay pending commands once. Safe to call repeatedly (e.g. on every reconnect). */
export async function syncTrip(
  userId: string,
  tripId: string,
  baseRevision?: number,
): Promise<SyncResult> {
  const pending = (await queued(userId, tripId)).filter((c) => c.status === 'pending');
  const out: SyncResult = { applied: 0, duplicate: 0, rejected: 0, offline: false, revoked: false };
  if (!pending.length) return out;
  try {
    const r = await api<{
      receipts: {
        clientId: string;
        result: 'applied' | 'duplicate' | 'rejected';
        reason?: string;
      }[];
    }>(`/api/v1/trips/${tripId}/sync`, {
      method: 'POST',
      json: {
        baseRevision,
        commands: pending.map((c) => ({ type: c.type, clientId: c.clientId, payload: c.payload })),
      },
    });
    const d = await db();
    for (const rec of r.receipts) {
      const c = pending.find((p) => p.clientId === rec.clientId);
      if (!c) continue;
      if (rec.result === 'rejected') {
        await d.put('queue', { ...c, status: 'rejected', reason: rec.reason });
        out.rejected++;
      } else {
        await d.delete('queue', c.clientId);
        out[rec.result]++;
      }
    }
  } catch (e) {
    if (e instanceof ApiError && e.offline) out.offline = true;
    else if (e instanceof ApiError && (e.status === 404 || e.status === 401)) {
      out.revoked = e.status === 404;
      await purgeTrip(userId, tripId);
    } else throw e;
  }
  return out;
}

/**
 * Make sure everything this page needs is in the service worker's caches, so a full reload works
 * offline. Browsers can satisfy repeat script loads from their memory cache without consulting the
 * service worker, so the worker alone may never see some chunks. Cache names match public/sw.js.
 */
export async function warmOfflineAssets(): Promise<boolean> {
  if (typeof window === 'undefined' || !('caches' in window)) return false;
  const urls = new Set<string>();
  for (const s of Array.from(document.scripts)) if (s.src) urls.add(s.src);
  for (const l of Array.from(document.querySelectorAll<HTMLLinkElement>('link[href]')))
    if (/stylesheet|preload|modulepreload/.test(l.rel)) urls.add(l.href);
  for (const e of performance.getEntriesByType('resource')) urls.add(e.name);
  // Production builds publish their full static asset list (apps/web/scripts/sw-manifest.mjs).
  try {
    const r = await fetch('/sw-assets.json', { cache: 'no-store' });
    if (r.ok)
      for (const a of ((await r.json()) as { assets: string[] }).assets)
        urls.add(new URL(a, location.href).href);
  } catch {
    /* development server or offline: use what this page loaded */
  }
  const statics = [...urls].filter((u) => {
    const url = new URL(u, location.href);
    return (
      url.origin === location.origin &&
      (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/maplibre/'))
    );
  });
  try {
    const cache = await caches.open('roamtwice-static-v1');
    const have = new Set((await cache.keys()).map((r) => r.url));
    const missing = statics.filter((u) => !have.has(u));
    const results = await Promise.allSettled(missing.map((u) => cache.add(u)));
    const pages = await caches.open('roamtwice-pages-v1');
    await pages.add(location.pathname);
    return results.every((r) => r.status === 'fulfilled');
  } catch {
    return false;
  }
}
