import type { NextConfig } from 'next';
import { resolve } from 'node:path';

// The monorepo keeps one .env at the root; Next.js only reads apps/web/.env*. Load the root file
// without overriding variables already set (CI, Docker and the shell win).
try {
  // Next runs with the app directory (apps/web) as the working directory.
  process.loadEnvFile(resolve(process.cwd(), '../../.env'));
} catch {
  // No root .env (production images, CI without one): rely on the environment.
}

const api = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self)' },
];

const config: NextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: [
    '@roamtwice/domain',
    '@roamtwice/simulation',
    '@roamtwice/fixtures',
    '@roamtwice/contracts',
  ],
  // Same-origin API: the browser only ever talks to the web origin; cookies stay first-party.
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${api}/api/:path*` }];
  },
  async headers() {
    return [
      { source: '/:path*', headers: securityHeaders },
      {
        source: '/geo/:file*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
        ],
      },
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
    ];
  },
};

export default config;
