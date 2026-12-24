"use client";

import { useSyncExternalStore } from "react";
import { MoonIcon, SunIcon } from "./icons";

// The theme is set before first paint by the inline script in layout.tsx (no flash).
// This button only flips it and remembers the choice.
const subscribe = (cb: () => void) => {
  const o = new MutationObserver(cb);
  o.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => o.disconnect();
};
const isDark = () => document.documentElement.dataset.theme === "dark";

export function ThemeToggle() {
  const dark = useSyncExternalStore(subscribe, isDark, () => false);
  function flip() {
    const next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("theme", next);
    } catch {}
  }
  return (
    <button
      type="button"
      onClick={flip}
      aria-label="Dark mode"
      aria-pressed={dark}
      className="grid size-9 place-items-center rounded-full text-muted transition-colors hover:bg-subtle hover:text-fg"
    >
      <SunIcon className="size-[18px] [[data-theme=dark]_&]:hidden" />
      <MoonIcon className="hidden size-[18px] [[data-theme=dark]_&]:block" />
    </button>
  );
}
