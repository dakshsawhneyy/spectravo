"use client";

import { useState } from "react";
import { Icon } from "@/components/sv/icons";

/** Copy a copy-only tab's text. Says "Copied", never "posted": nothing was sent anywhere. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-ghost btn-xs"
      onClick={() => {
        void navigator.clipboard?.writeText(text).catch(() => {});
        setDone(true);
        setTimeout(() => setDone(false), 2500);
      }}
    >
      <Icon id={done ? "check" : "copy"} />
      {done ? "Copied (not posted)" : label}
    </button>
  );
}
