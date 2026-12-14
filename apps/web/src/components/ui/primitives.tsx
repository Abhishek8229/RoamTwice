'use client';

import * as RSwitch from '@radix-ui/react-switch';
import * as RSlider from '@radix-ui/react-slider';
import * as RTooltip from '@radix-ui/react-tooltip';
import clsx from 'clsx';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { LABEL_TEXT, type FactLabel, type Provenance } from '@roamtwice/domain';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'light';
type Size = 'sm' | 'md' | 'lg';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-ember text-ink-950 hover:bg-[#ff7f62] shadow-[0_6px_20px_-6px_rgba(255,107,74,0.7)]',
  secondary: 'bg-ink-700 text-ink-100 hover:bg-ink-600 border border-white/10',
  ghost: 'bg-transparent text-ink-200 hover:bg-white/8 hover:text-white',
  danger: 'bg-risk text-white hover:bg-[#ef4b37]',
  light: 'bg-white text-ink-950 hover:bg-paper-2 border border-black/10',
};
const SIZES: Record<Size, string> = {
  sm: 'h-9 px-3 text-sm gap-1.5',
  md: 'h-11 px-4 text-[15px] gap-2',
  lg: 'h-13 px-6 text-base gap-2.5',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  busy?: boolean;
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', busy, icon, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      className={clsx(
        'tactile inline-flex min-w-11 select-none whitespace-nowrap items-center justify-center rounded-pill font-semibold disabled:cursor-not-allowed disabled:opacity-50',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? (
        <span
          className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent"
          aria-hidden
        />
      ) : (
        icon
      )}
      {children}
    </button>
  );
});

export function Card({
  className,
  children,
  as: As = 'section',
  ...rest
}: {
  className?: string;
  children: ReactNode;
  as?: 'section' | 'div' | 'article' | 'aside';
} & Record<string, unknown>) {
  return (
    <As
      className={clsx('rounded-card border border-white/8 bg-ink-900/80 p-4', className)}
      {...rest}
    >
      {children}
    </As>
  );
}

const LABEL_STYLE: Record<FactLabel, string> = {
  confirmed: 'bg-ok/20 text-[#7df0be] border-ok/40',
  user_supplied: 'bg-sky/15 text-[#a9d0ff] border-sky/40',
  provider_reported: 'bg-mint/15 text-[#9ff0d4] border-mint/40',
  estimated: 'bg-saffron/15 text-[#ffdc8f] border-saffron/40',
  simulated: 'bg-violet/15 text-[#dcc0ff] border-violet/40',
  unknown: 'bg-unknown/20 text-[#c9c2ff] border-unknown/50',
};
const LABEL_GLYPH: Record<FactLabel, string> = {
  confirmed: '✓',
  user_supplied: '✎',
  provider_reported: '◆',
  estimated: '≈',
  simulated: '◌',
  unknown: '?',
};

/** Short provenance label with an inspectable detail (source, retrieval time, note). */
export function EvidenceChip({
  provenance,
  compact,
}: {
  provenance: Provenance;
  compact?: boolean;
}) {
  const label = provenance.label;
  return (
    <RTooltip.Provider delayDuration={150}>
      <RTooltip.Root>
        <RTooltip.Trigger asChild>
          <button
            type="button"
            className={clsx(
              'inline-flex h-6 items-center gap-1 rounded-pill border px-2 text-[11px] font-semibold uppercase tracking-wide',
              LABEL_STYLE[label],
            )}
            aria-label={`${LABEL_TEXT[label]}. Source: ${provenance.source}${provenance.retrievedAt ? `, retrieved ${provenance.retrievedAt.slice(0, 10)}` : ''}${provenance.note ? `. ${provenance.note}` : ''}`}
          >
            <span aria-hidden>{LABEL_GLYPH[label]}</span>
            {!compact && LABEL_TEXT[label]}
          </button>
        </RTooltip.Trigger>
        <RTooltip.Portal>
          <RTooltip.Content
            sideOffset={6}
            className="z-50 max-w-xs rounded-xl border border-white/10 bg-ink-800 p-3 text-xs text-ink-100 shadow-float"
          >
            <p className="font-semibold">{LABEL_TEXT[label]}</p>
            <p className="mt-1 text-ink-300">Source: {provenance.source}</p>
            {provenance.retrievedAt && (
              <p className="text-ink-300">Retrieved: {provenance.retrievedAt.slice(0, 10)}</p>
            )}
            {provenance.note && <p className="mt-1 text-ink-200">{provenance.note}</p>}
            <RTooltip.Arrow className="fill-ink-800" />
          </RTooltip.Content>
        </RTooltip.Portal>
      </RTooltip.Root>
    </RTooltip.Provider>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  description,
  id,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  description?: string;
  id: string;
}) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <label htmlFor={id} className="cursor-pointer text-sm">
        <span className="font-medium text-ink-100">{label}</span>
        {description && <span className="block text-xs text-ink-300">{description}</span>}
      </label>
      <RSwitch.Root
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        className="relative h-7 w-12 shrink-0 rounded-pill bg-ink-600 transition-colors data-[state=checked]:bg-ember"
      >
        <RSwitch.Thumb className="block size-6 translate-x-0.5 rounded-full bg-white shadow transition-transform duration-200 [transition-timing-function:var(--ease-spring)] data-[state=checked]:translate-x-[22px]" />
      </RSwitch.Root>
    </div>
  );
}

export function Slider({
  value,
  onChange,
  min,
  max,
  step,
  label,
  format,
  id,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step: number;
  label: string;
  format?: (v: number) => string;
  id: string;
}) {
  return (
    <div className="py-1.5">
      <div className="mb-2 flex items-center justify-between text-sm">
        <label id={`${id}-label`} className="font-medium text-ink-100">
          {label}
        </label>
        <output className="font-mono text-saffron" aria-live="polite">
          {format ? format(value) : value}
        </output>
      </div>
      <RSlider.Root
        value={[value]}
        min={min}
        max={max}
        step={step}
        onValueChange={(v) => onChange(v[0]!)}
        className="relative flex h-7 touch-none select-none items-center"
        aria-labelledby={`${id}-label`}
      >
        <RSlider.Track className="relative h-2 grow rounded-pill bg-ink-600">
          <RSlider.Range className="absolute h-full rounded-pill bg-gradient-to-r from-saffron to-ember" />
        </RSlider.Track>
        <RSlider.Thumb
          aria-labelledby={`${id}-label`}
          aria-valuetext={format ? format(value) : String(value)}
          className="block size-6 rounded-full border-2 border-ember bg-white shadow-float transition-transform hover:scale-110"
        />
      </RSlider.Root>
    </div>
  );
}

export function Badge({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: 'neutral' | 'ok' | 'warn' | 'risk' | 'unknown' | 'sample';
  children: ReactNode;
  className?: string;
}) {
  const tones = {
    neutral: 'bg-white/8 text-ink-200',
    ok: 'bg-ok/20 text-[#7df0be]',
    warn: 'bg-warn/25 text-[#ffd27a]',
    risk: 'bg-risk/25 text-[#ffb3a8]',
    unknown: 'bg-unknown/25 text-[#c9c2ff]',
    sample: 'bg-violet/20 text-[#e2ccff] border border-violet/40',
  };
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 rounded-pill px-2.5 py-0.5 text-xs font-semibold',
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-md border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[11px] text-ink-200">
      {children}
    </kbd>
  );
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-sm text-ink-300">
      <span
        className="size-4 animate-spin rounded-full border-2 border-ink-400 border-t-saffron"
        aria-hidden
      />
      {label}
    </span>
  );
}

export function EmptyState({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-card border border-dashed border-white/15 p-8 text-center">
      <p className="font-display text-xl font-semibold text-white">{title}</p>
      <p className="mx-auto mt-2 max-w-md text-sm text-ink-300">{body}</p>
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  );
}

export function ErrorNote({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const e = error as { message?: string; detail?: { correlationId?: string } };
  return (
    <div
      role="alert"
      className="rounded-xl border border-risk/40 bg-risk/10 p-3 text-sm text-[#ffd0c9]"
    >
      <p>{e?.message ?? 'Something went wrong.'}</p>
      <div className="mt-2 flex items-center gap-3">
        {onRetry && (
          <Button size="sm" variant="secondary" onClick={onRetry}>
            Retry
          </Button>
        )}
        {e?.detail?.correlationId && (
          <span className="font-mono text-[11px] text-ink-400">
            Ref {e.detail.correlationId.slice(0, 8)}
          </span>
        )}
      </div>
    </div>
  );
}
