import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { LookupFunction } from 'node:net';

/**
 * Fetch a user-supplied URL without exposing internal services (SSRF). Every hop is checked:
 * http(s) only, ports 80/443, a public unicast address (validated inside the socket's own DNS
 * lookup, so a rebinding answer cannot slip in), at most 3 redirects, a byte cap and a time cap.
 */
export class UnsafeUrlError extends Error {}

const PRIVATE_V4: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
const v4 = (ip: string) => ip.split('.').reduce((a, o) => (a << 8) + Number(o), 0) >>> 0;
export function isPublicAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const n = v4(ip);
    return !PRIVATE_V4.some(([base, bits]) => {
      const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
      return (n & mask) === (v4(base) & mask);
    });
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    if (s === '::' || s === '::1') return false;
    if (s.startsWith('::ffff:')) return isPublicAddress(s.slice(7));
    return !/^(fc|fd|fe8|fe9|fea|feb|ff|2001:db8|64:ff9b)/.test(s);
  }
  return false;
}

const safeLookup: LookupFunction = (hostname, options, cb) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err, '', 0);
    const list = addresses as unknown as { address: string; family: number }[];
    const ok = list.find((a) => isPublicAddress(a.address));
    if (!ok || list.some((a) => !isPublicAddress(a.address)))
      return cb(new UnsafeUrlError('That address points to a private network'), '', 0);
    if ((options as { all?: boolean }).all) return cb(null, [ok] as never, 0);
    cb(null, ok.address, ok.family);
  });
};

export interface SafeResponse {
  readonly url: string;
  readonly status: number;
  readonly contentType: string;
  readonly body: Buffer;
  readonly truncated: boolean;
}

export async function safeFetch(
  raw: string,
  opts: { maxBytes?: number; timeoutMs?: number; maxRedirects?: number } = {},
): Promise<SafeResponse> {
  const maxBytes = opts.maxBytes ?? 512 * 1024;
  const deadline = Date.now() + (opts.timeoutMs ?? 6000);
  let current = raw;
  for (let hop = 0; hop <= (opts.maxRedirects ?? 3); hop++) {
    let u: URL;
    try {
      u = new URL(current);
    } catch {
      throw new UnsafeUrlError('That is not a valid link');
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:')
      throw new UnsafeUrlError('Only http and https links can be imported');
    if (u.username || u.password) throw new UnsafeUrlError('Links with credentials are refused');
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    if (port !== 80 && port !== 443)
      throw new UnsafeUrlError('Only standard web ports are allowed');
    if (
      net.isIP(u.hostname.replace(/^\[|\]$/g, '')) &&
      !isPublicAddress(u.hostname.replace(/^\[|\]$/g, ''))
    )
      throw new UnsafeUrlError('That address points to a private network');
    const res = await new Promise<SafeResponse & { location?: string }>((resolve, reject) => {
      const lib = u.protocol === 'https:' ? https : http;
      const req = lib.request(
        u,
        {
          method: 'GET',
          lookup: safeLookup,
          headers: {
            'user-agent': 'RoamTwice-import/1.0 (+https://github.com/Abhishek8229/RoamTwice)',
            accept: 'text/html,text/plain;q=0.9,*/*;q=0.1',
          },
          timeout: Math.max(500, deadline - Date.now()),
        },
        (r) => {
          const chunks: Buffer[] = [];
          let size = 0;
          let truncated = false;
          r.on('data', (c: Buffer) => {
            if (size + c.length > maxBytes) {
              chunks.push(c.subarray(0, maxBytes - size));
              size = maxBytes;
              truncated = true;
              r.destroy();
              return;
            }
            chunks.push(c);
            size += c.length;
          });
          const done = () =>
            resolve({
              url: u.toString(),
              status: r.statusCode ?? 0,
              contentType: String(r.headers['content-type'] ?? ''),
              body: Buffer.concat(chunks),
              truncated,
              location: r.headers.location,
            });
          r.on('end', done);
          r.on('close', done);
          r.on('error', (e) => (truncated ? done() : reject(e)));
        },
      );
      req.on('timeout', () => req.destroy(new Error('The site took too long to answer')));
      req.on('error', reject);
      req.end();
    });
    if (res.status >= 300 && res.status < 400 && res.location) {
      current = new URL(res.location, u).toString();
      continue;
    }
    return res;
  }
  throw new UnsafeUrlError('Too many redirects');
}
