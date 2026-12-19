"use server";

// The one write on the settings page (M6, S-146): the time zone. Like every Server Action in this project, it checks the session itself
// (an action is reachable by a plain POST) and acts only on the signed-in user's own row. Next.js checks the Origin header on the call.
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { adoptBrowserTimeZone, saveTimeZone } from "@/lib/settings-save";

export async function saveTimezoneAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const ok = await saveTimeZone({ userId: user.userId, workspaceId: user.workspaceId }, form.get("timezone"));
  redirect(ok ? "/settings?c=tz_saved" : "/settings?e=tz_bad");
}

// First sign-in (S-157): the browser tells Spectravo its own time zone once, and it is kept ONLY while the account still has the schema
// default and has never saved a zone (see adoptBrowserTimeZone). It is a Server Action, so Next.js checks the Origin header like every other
// write; the session is checked here too, and only the signed-in user's own row can change. The answer is true only when the row changed.
export async function adoptBrowserTimeZoneAction(form: FormData): Promise<boolean> {
  const user = await getCurrentUser();
  if (!user) return false;
  return adoptBrowserTimeZone({ userId: user.userId, workspaceId: user.workspaceId }, form.get("timezone"));
}
