'use client';

import Link from 'next/link';
import { useSession } from '@/lib/auth-client';
import { Logo } from './Logo';

export function SiteNav({ tone = 'dark' }: { tone?: 'dark' | 'glass' }) {
  const { data } = useSession();
  return (
    <nav
      aria-label="Primary"
      className={`flex items-center justify-between gap-3 px-4 py-3 ${tone === 'glass' ? 'glass rounded-pill' : ''}`}
    >
      <Link href="/" className="flex items-center gap-2" aria-label="RoamTwice home">
        <Logo />
      </Link>
      <div className="flex items-center gap-1 text-sm">
        <Link
          href="/explore"
          className="whitespace-nowrap rounded-pill px-3 py-2 text-ink-200 hover:bg-white/10 hover:text-white"
        >
          Explore
        </Link>
        {data?.user ? (
          <Link
            href="/dashboard"
            className="whitespace-nowrap rounded-pill bg-white px-4 py-2 font-semibold text-ink-950"
          >
            My trips
          </Link>
        ) : (
          <>
            <Link
              href="/sign-in"
              className="whitespace-nowrap rounded-pill px-3 py-2 text-ink-200 hover:bg-white/10 hover:text-white"
            >
              Sign in
            </Link>
            <Link
              href="/sign-up"
              className="whitespace-nowrap rounded-pill bg-white px-4 py-2 font-semibold text-ink-950"
            >
              <span className="sm:hidden">Join</span>
              <span className="hidden sm:inline">Create account</span>
            </Link>
          </>
        )}
      </div>
    </nav>
  );
}
