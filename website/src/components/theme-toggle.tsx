"use client";

import { MoonIcon, SunIcon } from "./icons";

// The theme is set before first paint by the inline script in layout.tsx (no flash).
// This button only flips it and remembers the choice.
export function ThemeToggle() {
  function flip() {
    const root = document.documentElement;
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    root.dataset.theme = next;
    try {
      localStorage.setItem("theme", next);
    } catch {}
  }
  return (
    <button
      type="button"
      onClick={flip}
      aria-label="Switch between light and dark theme"
      className="grid size-9 place-items-center rounded-full text-muted transition-colors hover:bg-subtle hover:text-fg"
    >
      <SunIcon className="size-[18px] [[data-theme=dark]_&]:hidden" />
      <MoonIcon className="hidden size-[18px] [[data-theme=dark]_&]:block" />
    </button>
  );
}
