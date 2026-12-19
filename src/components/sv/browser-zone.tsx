"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { adoptBrowserTimeZoneAction } from "@/app/settings-actions";

// First sign-in (S-157): tell the server the browser's time zone, once per browser tab session. The server decides (only an account that
// still has the default and never saved a zone takes it; anything else is ignored), so this component holds no rule of its own. When the
// server did change it, the page is refreshed so the week and the times show the right clock straight away.
const DONE = "sv-tz-offered";

export function BrowserZone() {
  const router = useRouter();
  useEffect(() => {
    try {
      if (sessionStorage.getItem(DONE)) return;
      sessionStorage.setItem(DONE, "1");
    } catch {
      // storage blocked: still offer it once for this page view
    }
    let zone = "";
    try {
      zone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";
    } catch {
      return;
    }
    if (!zone) return;
    const form = new FormData();
    form.set("timezone", zone);
    adoptBrowserTimeZoneAction(form)
      .then((changed) => {
        if (changed) router.refresh();
      })
      .catch(() => {});
  }, [router]);
  return null;
}
