import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { trustProxyHops } from '../src/server';

describe('client address behind proxies (rate-limit keys)', () => {
  const ipWith = async (hops: number, xff: string) => {
    const app = Fastify({ trustProxy: trustProxyHops(hops) });
    app.get('/ip', async (req) => ({ ip: req.ip }));
    const r = await app.inject({
      method: 'GET',
      url: '/ip',
      remoteAddress: '10.0.0.5',
      headers: { 'x-forwarded-for': xff },
    });
    await app.close();
    return (r.json() as { ip: string }).ip;
  };

  it('ignores a client-written left-most X-Forwarded-For entry', async () => {
    // The load balancer appended the real peer (203.0.113.9) after the spoofed value.
    expect(await ipWith(1, '6.6.6.6, 203.0.113.9')).toBe('203.0.113.9');
    // With CloudFront in front, two hops are trusted.
    expect(await ipWith(2, '6.6.6.6, 198.51.100.7, 203.0.113.9')).toBe('198.51.100.7');
    // No trusted hops: the socket address.
    expect(await ipWith(0, '6.6.6.6')).toBe('10.0.0.5');
  });
});
