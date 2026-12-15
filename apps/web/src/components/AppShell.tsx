import { SiteNav } from './SiteNav';

/** Page chrome for non-map surfaces (dashboard, settings, community). */
export function AppShell({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-dvh bg-[radial-gradient(ellipse_at_top,#121b31,transparent_60%)]">
      <header className={`mx-auto ${wide ? 'max-w-7xl' : 'max-w-5xl'}`}>
        <SiteNav />
      </header>
      <main id="main" className={`mx-auto px-4 pb-16 pt-4 ${wide ? 'max-w-7xl' : 'max-w-5xl'}`}>
        {children}
      </main>
    </div>
  );
}

export function PageTitle({
  title,
  kicker,
  actions,
}: {
  title: string;
  kicker?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        {kicker && (
          <p className="text-xs font-semibold uppercase tracking-wider text-saffron">{kicker}</p>
        )}
        <h1 className="font-display text-3xl font-bold tracking-tight text-white sm:text-4xl">
          {title}
        </h1>
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
  id,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
  id: string;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-semibold text-ink-100">
        {label}
      </label>
      {children}
      {hint && !error && <p className="text-xs text-ink-400">{hint}</p>}
      {error && (
        <p className="text-xs font-semibold text-[#ffb3a8]" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export const inputClass =
  'h-12 w-full rounded-2xl border border-white/10 bg-ink-800 px-4 text-base text-white placeholder:text-ink-400 focus:border-saffron focus:outline-none';
