import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Composer } from "@/components/composer/composer";
import { SvShell } from "@/components/sv/sv-shell";
import { getCurrentUser } from "@/lib/auth";
import { HOWTO_COOKIE } from "@/lib/platform-status";
import { loadComposerInit } from "./load";

export const dynamic = "force-dynamic";

// A new draft. The first save gives it an address (/compose/<id>), so reloading comes back to it.
// ?c=connected = the user just connected Bluesky from here ("Connect Bluesky" in the composer) and came back.
export default async function NewComposePage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const q = await searchParams;
  const showHowTo = (await cookies()).get(HOWTO_COOKIE)?.value !== "1";
  const { init } = await loadComposerInit(user, null);
  return (
    <SvShell active="write" user={init.who}>
      <Composer init={{ ...init, showHowTo, justConnected: q.c === "connected" }} />
    </SvShell>
  );
}
