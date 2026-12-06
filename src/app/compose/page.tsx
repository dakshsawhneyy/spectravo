import { redirect } from "next/navigation";
import { Composer } from "@/components/composer/composer";
import { SvShell } from "@/components/sv/sv-shell";
import { getCurrentUser } from "@/lib/auth";
import { loadComposerInit } from "./load";

export const dynamic = "force-dynamic";

// A new draft. The first save gives it an address (/compose/<id>), so reloading comes back to it.
export default async function NewComposePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const { init } = await loadComposerInit(user, null);
  return (
    <SvShell active="write" user={init.who}>
      <Composer init={init} />
    </SvShell>
  );
}
