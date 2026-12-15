/**
 * Placeholder while a map's code, style and first tiles load, so the map area is never a blank
 * black panel. Used both as the lazy chunk's `loading` fallback and inside the map until its
 * `load` event, so the two phases look the same. No text large enough to compete for LCP.
 */
export function MapLoading({ label, variant }: { label: string; variant: 'map' | 'globe' }) {
  return (
    <div className="pointer-events-none absolute inset-0 bg-ink-950" role="status">
      {variant === 'globe' ? (
        // Roughly where the globe settles: above the fold on phones, right of the copy on desktop.
        <div className="absolute inset-x-0 top-0 bottom-[35%] flex flex-col items-center justify-center gap-3 md:bottom-0 md:left-[38%] md:right-[27rem]">
          <div
            aria-hidden
            className="aspect-square w-[min(88vw,58vh)] motion-safe:animate-pulse rounded-full bg-[radial-gradient(circle_at_38%_32%,#1d2c4a,#0b1222_68%)] shadow-[0_0_90px_rgb(90_169_255/0.16)] md:w-[min(34vw,72vh)]"
          />
          <p className="text-xs text-ink-400">{label}</p>
        </div>
      ) : (
        <div className="absolute inset-0 grid place-items-center bg-[radial-gradient(circle_at_50%_45%,#121b31,#070b16_70%)]">
          <p className="flex items-center gap-2 text-sm text-ink-400">
            <span aria-hidden className="size-2 motion-safe:animate-pulse rounded-full bg-sky" />
            {label}
          </p>
        </div>
      )}
    </div>
  );
}
