import { connect } from 'node:net';

/**
 * Rate-limit counters live in Redis (key prefix `rl:`) and outlive the API process, so a second
 * local run within the hour inherits the first run's counts and hits limits such as
 * "10 publications per hour". Each suite starts from fresh counters, as it does in CI.
 * The limits themselves are unchanged.
 */
export default async function globalSetup(): Promise<void> {
  const url = new URL(process.env.REDIS_URL ?? 'redis://localhost:26379');
  const script = "for _,k in ipairs(redis.call('keys','rl:*')) do redis.call('del',k) end return 1";
  const args = ['EVAL', script, '0'];
  const frame = `*${args.length}\r\n${args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`).join('')}`;
  await new Promise<void>((resolve) => {
    const socket = connect(Number(url.port || 6379), url.hostname, () => {
      if (url.password) {
        const pw = decodeURIComponent(url.password);
        socket.write(`*2\r\n$4\r\nAUTH\r\n$${Buffer.byteLength(pw)}\r\n${pw}\r\n`);
      }
      socket.write(frame);
    });
    socket.setTimeout(3000, () => socket.destroy());
    socket.on('data', () => socket.end());
    // Not fatal: without Redis the servers would fail to start anyway and report it clearly.
    socket.on('error', () => resolve());
    socket.on('close', () => resolve());
  });
}
