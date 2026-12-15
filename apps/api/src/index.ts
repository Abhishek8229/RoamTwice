import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { createDb } from '@roamtwice/db';
import { createAuth } from './auth';
import { loadEnv } from './env';
import { makeCipher } from './lib/crypto';
import { createMailer } from './lib/mail';
import { createStorage } from './lib/storage';
import { buildServer } from './server';
import { createDispatcher } from './services/outbox';
import { createHub } from './ws/hub';
import { createAiModel } from './services/ai';
import { createOptimizer } from './services/optimizer';

async function main() {
  const env = loadEnv();
  const db = createDb({ url: env.DATABASE_URL, max: 15, applicationName: 'roamtwice-api' });
  const redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, lazyConnect: false });
  const sub = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const pub = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const connection = { url: env.REDIS_URL };
  const queues = {
    simulation: new Queue('simulation', { connection }),
    ops: new Queue('ops', { connection }),
    render: new Queue('render', { connection }),
  };
  const storage = createStorage(env);
  let dispatcher: ReturnType<typeof createDispatcher> | null = null;

  const { app, deps } = await buildServer(
    (log) => {
      const mailer = createMailer(env, log);
      const hub = createHub(db, sub, pub, log);
      dispatcher = createDispatcher(db, pub, log);
      return {
        env,
        db,
        redis,
        auth: createAuth(env, db, mailer),
        cipher: makeCipher(env.APP_ENCRYPTION_KEY),
        mailer,
        queues,
        hub,
        storage,
        log,
        ai: createAiModel(env),
        optimizer: createOptimizer(env.OPTIMIZER_URL),
      };
    },
    { kick: () => dispatcher?.kick(), trustProxyHops: env.TRUST_PROXY_HOPS },
  );

  await storage
    .ensureBucket()
    .catch((err) =>
      app.log.warn(
        { err: (err as Error).message },
        'object storage not reachable; uploads disabled until it is',
      ),
    );
  dispatcher!.start(1000);
  const recheck = setInterval(() => void deps.hub.recheckAll().catch(() => undefined), 60_000);
  recheck.unref();

  await app.listen({ port: env.API_PORT, host: '0.0.0.0' });

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    clearInterval(recheck);
    dispatcher?.stop();
    deps.hub.closeAll();
    await app.close();
    await dispatcher?.drain();
    await Promise.allSettled([
      ...Object.values(queues).map((q) => q.close()),
      redis.quit(),
      sub.quit(),
      pub.quit(),
      db.$disconnect(),
    ]);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
