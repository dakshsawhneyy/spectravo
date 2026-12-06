import { notFound, redirect } from "next/navigation";
import { Composer } from "@/components/composer/composer";
import { SvShell } from "@/components/sv/sv-shell";
import { getCurrentUser } from "@/lib/auth";
import { loadComposerInit } from "../load";

export const dynamic = "force-dynamic";

// An existing draft (or a post that already left draft: then the composer shows the banner and its tabs read-only).
export default async function ComposeDraftPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { init, found } = await loadComposerInit(user, id);
  if (!found) notFound();
  return (
    <SvShell active="write" user={init.who}>
      {/* key: opening another draft starts a fresh composer (its own autosave, its own client id) */}
      <Composer key={id} init={init} />
    </SvShell>
  );
}
