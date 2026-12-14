'use client';

import { create } from 'zustand';
import clsx from 'clsx';

interface Toast {
  id: number;
  message: string;
  tone: 'info' | 'ok' | 'risk';
  action?: { label: string; run: () => void };
}

const useToasts = create<{
  items: Toast[];
  push: (t: Omit<Toast, 'id'>) => void;
  dismiss: (id: number) => void;
}>((set) => ({
  items: [],
  push: (t) => {
    const id = Date.now() + Math.random();
    set((s) => ({ items: [...s.items.slice(-3), { ...t, id }] }));
    setTimeout(
      () => set((s) => ({ items: s.items.filter((x) => x.id !== id) })),
      t.action ? 8000 : 4500,
    );
  },
  dismiss: (id) => set((s) => ({ items: s.items.filter((x) => x.id !== id) })),
}));

export const toast = (message: string, tone: Toast['tone'] = 'info', action?: Toast['action']) =>
  useToasts.getState().push({ message, tone, action });

export function Toaster() {
  const { items, dismiss } = useToasts();
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-4 z-[90] flex flex-col items-center gap-2 px-4"
    >
      {items.map((t) => (
        <div
          key={t.id}
          className={clsx(
            'rise pointer-events-auto flex max-w-md items-center gap-3 rounded-2xl px-4 py-3 text-sm shadow-float',
            t.tone === 'risk'
              ? 'bg-risk text-white'
              : t.tone === 'ok'
                ? 'bg-ok text-white'
                : 'bg-ink-700 text-ink-100',
          )}
        >
          <span>{t.message}</span>
          {t.action && (
            <button
              className="rounded-pill bg-white/20 px-3 py-1 font-semibold"
              onClick={() => {
                t.action!.run();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button
            aria-label="Dismiss"
            className="ml-1 opacity-70 hover:opacity-100"
            onClick={() => dismiss(t.id)}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
