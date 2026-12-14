import { HttpError } from '@roamtwice/contracts';
import type { z } from 'zod';

export function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw new HttpError(422, 'validation_failed', 'Some fields need attention', {
      fieldIssues: r.error.issues
        .slice(0, 20)
        .map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return r.data;
}

export const page = (cursor: string | undefined, limit: number | undefined) => ({
  take: Math.min(Math.max(limit ?? 20, 1), 100),
  cursor: cursor ? { id: cursor } : undefined,
  skip: cursor ? 1 : 0,
});
