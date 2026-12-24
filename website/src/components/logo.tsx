/** Spectravo mark: one voice (the dot) fanning out into a spectrum of lines. */
export function LogoMark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden focusable="false">
      <rect width="32" height="32" rx="9" fill="var(--accent)" />
      <circle cx="9" cy="16" r="3" fill="#fff" />
      <g stroke="#fff" strokeWidth="2" strokeLinecap="round" fill="none">
        <path d="M12 16 C17 16 18 8.5 24 8.5" opacity=".55" />
        <path d="M12 16 C17 16 18 13.5 24 13.5" opacity=".8" />
        <path d="M12 16 C17 16 18 18.5 24 18.5" opacity=".8" />
        <path d="M12 16 C17 16 18 23.5 24 23.5" opacity=".55" />
      </g>
    </svg>
  );
}

/** `href` defaults to the page's own top; pages other than the front page pass the front page's URL. */
export function Logo({ href = "#top", label = "Spectravo, back to top" }: { href?: string; label?: string }) {
  return (
    <a href={href} className="flex items-center gap-2.5 rounded-lg" aria-label={label}>
      <LogoMark className="size-8" />
      <span className="text-[17px] font-semibold tracking-[-0.02em]">Spectravo</span>
    </a>
  );
}
