import { describe, expect, it } from 'vitest';
import { isPublicAddress, safeFetch, UnsafeUrlError } from '../src/lib/safe-fetch';
import { pageText } from '../src/routes/media';

describe('link imports never reach internal services (SSRF)', () => {
  it('classifies addresses', () => {
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.20.0.1',
      '192.168.1.5',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      'fd00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
    ])
      expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])
      expect(isPublicAddress(ip), ip).toBe(true);
  });

  it('refuses private targets, odd schemes, ports and credentials before connecting', async () => {
    for (const url of [
      'http://127.0.0.1/admin',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/',
      'http://localhost:4000/api/v1/metrics',
      'file:///etc/passwd',
      'ftp://example.com/x',
      'https://example.com:8443/',
      'https://user:pass@example.com/',
    ])
      await expect(safeFetch(url), url).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it('reduces a page to readable text without scripts', () => {
    const r = pageText(
      '<html><head><title>Booking &amp; more</title><meta property="og:description" content="PNR 1234567890"><script>alert(1)</script></head><body><p>Dep 06:05</p><style>p{}</style></body></html>',
      'text/html; charset=utf-8',
    );
    expect(r.title).toBe('Booking & more');
    expect(r.text).toContain('PNR 1234567890');
    expect(r.text).toContain('Dep 06:05');
    expect(r.text).not.toContain('alert');
  });
});
