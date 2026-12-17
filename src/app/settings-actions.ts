"use server";

// The one write on the settings page (M6, S-146): the time zone. Like every Server Action in this project, it checks the session itself
// (an action is reachable by a plain POST) and acts only on the signed-in user's own row. Next.js checks the Origin header on the call.
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { saveTimeZone } from "@/lib/settings-save";

export async function saveTimezoneAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const ok = await saveTimeZone({ userId: user.userId, workspaceId: user.workspaceId }, form.get("timezone"));
  redirect(ok ? "/settings?c=tz_saved" : "/settings?e=tz_bad");
}
