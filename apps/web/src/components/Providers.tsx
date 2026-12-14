'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { usePrefs } from '@/lib/prefs';
import { Toaster } from './ui/Toast';

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 15_000,
            retry: (n, err) =>
              n < 2 &&
              (err as { status?: number }).status !== 404 &&
              (err as { status?: number }).status !== 401,
            refetchOnWindowFocus: true,
          },
        },
      }),
  );
  const reduced = usePrefs((s) => s.reducedMotion);
  useEffect(() => {
    const el = document.documentElement;
    if (reduced === true) el.dataset.motion = 'reduced';
    else delete el.dataset.motion;
  }, [reduced]);
  useEffect(() => {
    if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined);
    }
  }, []);
  return (
    <QueryClientProvider client={client}>
      {children}
      <Toaster />
    </QueryClientProvider>
  );
}
