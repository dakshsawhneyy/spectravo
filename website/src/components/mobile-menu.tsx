"use client";

import { useEffect, useRef } from "react";

// Small-screen section menu. Closes when you pick a link, press Escape, or tap outside.
export function MobileMenu({ items }: { items: { href: string; label: string }[] }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const d = ref.current;
      if (!d?.open) return;
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !d.contains(e.target as Node)) d.open = false;
    };
    document.addEventListener("keydown", close);
    document.addEventListener("click", close);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("click", close);
    };
  }, []);
  return (
    <details ref={ref} className="relative lg:hidden">
      <summary className="grid size-9 cursor-pointer list-none place-items-center rounded-full text-muted hover:bg-subtle hover:text-fg [&::-webkit-details-marker]:hidden" aria-label="Sections menu">
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
          <path d="M4 8h16M4 16h16" />
        </svg>
      </summary>
      <nav aria-label="Sections" className="absolute right-0 top-11 grid w-56 gap-0.5 rounded-2xl bg-surface p-2 shadow-[var(--sh-pop)]">
        {items.map((n) => (
          <a key={n.href} href={n.href} onClick={() => ref.current && (ref.current.open = false)} className="rounded-xl px-3 py-2.5 text-[15px] font-medium hover:bg-subtle">
            {n.label}
          </a>
        ))}
      </nav>
    </details>
  );
}
