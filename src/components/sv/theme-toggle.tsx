"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/sv/icons";

// Light / dark for the composer look. Light is the default; the choice is remembered in this browser only.
// (The theme lives on the .sv wrapper as data-theme, which is what the stylesheet reads.)
const KEY = "sv-theme";

export function ThemeToggle() {
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(KEY);
    } catch {
      /* private mode: stay light */
    }
    if (saved === "dark" || saved === "light") {
      document.querySelector(".sv")?.setAttribute("data-theme", saved);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reading a browser-only value after mount
      setTheme(saved);
    }
  }, []);

  const flip = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.querySelector(".sv")?.setAttribute("data-theme", next);
    try {
      localStorage.setItem(KEY, next);
    } catch {
      /* private mode */
    }
  };

  return (
    <button type="button" className="icon-btn theme-toggle" onClick={flip} aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"} title="Light / dark">
      <Icon id="sun" className="sun" />
      <Icon id="moon" className="moon" />
    </button>
  );
}
