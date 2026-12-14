/** Two arcs: the planned trip and the lived one. */
export function Logo({ size = 28, withWord = true }: { size?: number; withWord?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2">
      <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
        <circle cx="16" cy="16" r="15" fill="#0b1222" stroke="#2a3a5e" />
        <path
          d="M6 21 C 10 9, 22 9, 26 21"
          fill="none"
          stroke="#ffc145"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeDasharray="2.5 3"
        />
        <path
          d="M6 21 C 11 13, 21 13, 26 21"
          fill="none"
          stroke="#ff6b4a"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
        <circle cx="26" cy="21" r="2.6" fill="#fbfaf7" />
        <circle cx="6" cy="21" r="2" fill="#4ad6a7" />
      </svg>
      {withWord && (
        <span className="font-display text-lg font-bold tracking-tight text-white">RoamTwice</span>
      )}
    </span>
  );
}
