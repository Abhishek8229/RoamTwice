'use client';

/** Same-origin API client. All requests carry the session cookie; nothing chooses its own identity. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail: {
      correlationId?: string;
      fieldIssues?: { path: string; message: string }[];
      recovery?: Record<string, unknown>;
      retryAfterSec?: number;
    } = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
  get offline() {
    return this.code === 'offline';
  }
}

export function newId(prefix = 'c'): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

export async function api<T>(
  path: string,
  init: RequestInit & { json?: unknown; idempotencyKey?: string; signal?: AbortSignal } = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.json !== undefined) headers.set('content-type', 'application/json');
  if (init.idempotencyKey) headers.set('idempotency-key', init.idempotencyKey);
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers,
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(
      0,
      'offline',
      'You appear to be offline. Your change is kept on this device and will retry.',
    );
  }
  const text = await res.text();
  const body = text ? safeJson(text) : null;
  if (!res.ok) {
    const e = (
      body as {
        error?: {
          code: string;
          message: string;
          correlationId?: string;
          fieldIssues?: { path: string; message: string }[];
          recovery?: Record<string, unknown>;
          retryAfterSec?: number;
        };
      } | null
    )?.error;
    throw new ApiError(
      res.status,
      e?.code ?? 'http_error',
      e?.message ?? `Request failed (${res.status})`,
      e ?? {},
    );
  }
  return body as T;
}

function safeJson(t: string): unknown {
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
}
