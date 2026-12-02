"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

// While a post is in flight (queued / publishing / not sure yet), ask the server to
// re-render this page every 2 seconds, so the status moves by itself. Stops by itself
// once the page is rendered with active={false} (live or failed).
export function AutoRefresh({ active, everyMs = 2000 }: { active: boolean; everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => router.refresh(), everyMs);
    return () => clearInterval(t);
  }, [active, everyMs, router]);
  return null;
}
