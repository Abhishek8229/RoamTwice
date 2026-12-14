import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client';

export * from './generated/prisma/client';
export { PrismaClient };

export interface DbOptions {
  readonly url: string;
  readonly max?: number;
  readonly applicationName?: string;
}

/** Create a Prisma client over node-postgres with explicit pool limits and timeouts. */
export function createDb(opts: DbOptions): PrismaClient {
  const adapter = new PrismaPg({
    connectionString: opts.url,
    max: opts.max ?? 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 15_000,
    application_name: opts.applicationName ?? 'roamtwice',
  });
  return new PrismaClient({ adapter });
}

export type Db = PrismaClient;
