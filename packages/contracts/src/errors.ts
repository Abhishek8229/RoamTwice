import { z } from 'zod';

export const ERROR_CODES = [
  'bad_request',
  'validation_failed',
  'unauthenticated',
  'forbidden',
  'not_found',
  'conflict',
  'stale_revision',
  'idempotency_mismatch',
  'rate_limited',
  'payload_too_large',
  'provider_unavailable',
  'not_configured',
  'gone',
  'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES),
    message: z.string(),
    correlationId: z.string(),
    fieldIssues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    retryAfterSec: z.number().optional(),
    /** Recovery hints, e.g. current head revision for a stale write. */
    recovery: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly extra: {
      fieldIssues?: { path: string; message: string }[];
      retryAfterSec?: number;
      recovery?: Record<string, unknown>;
    } = {},
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const errors = {
  badRequest: (m = 'Bad request') => new HttpError(400, 'bad_request', m),
  unauthenticated: () => new HttpError(401, 'unauthenticated', 'Sign in to continue'),
  forbidden: (m = 'You do not have access to this') => new HttpError(403, 'forbidden', m),
  notFound: (m = 'Not found') => new HttpError(404, 'not_found', m),
  conflict: (m: string, recovery?: Record<string, unknown>) =>
    new HttpError(409, 'conflict', m, { recovery }),
  stale: (recovery: Record<string, unknown>) =>
    new HttpError(
      409,
      'stale_revision',
      'This plan changed since you loaded it. Review the latest version and try again.',
      { recovery },
    ),
  idempotencyMismatch: () =>
    new HttpError(
      422,
      'idempotency_mismatch',
      'This request ID was already used with a different payload',
    ),
  rateLimited: (retryAfterSec: number) =>
    new HttpError(429, 'rate_limited', 'Too many requests. Please wait and retry.', {
      retryAfterSec,
    }),
  notConfigured: (m: string) => new HttpError(503, 'not_configured', m),
  gone: (m = 'This link has expired or was revoked') => new HttpError(410, 'gone', m),
};
