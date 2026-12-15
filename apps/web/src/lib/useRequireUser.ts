'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useSession } from './auth-client';

/** Client guard: sends signed-out visitors to sign in and back here afterwards. The API enforces access regardless. */
export function useRequireUser(opts: { redirect?: boolean } = {}) {
  const { data, isPending } = useSession();
  const router = useRouter();
  const path = usePathname();
  useEffect(() => {
    if (opts.redirect !== false && !isPending && !data?.user)
      router.replace(`/sign-in?next=${encodeURIComponent(path)}`);
  }, [isPending, data, router, path, opts.redirect]);
  return { user: data?.user ?? null, loading: isPending };
}
