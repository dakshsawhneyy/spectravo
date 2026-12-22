"use server";

// The buttons of the check-by-hand screen on the post page (M5a A5). Every action checks the session itself (a Server Action is also reachable by a plain
// POST), limits every query to the signed-in workspace, and hands the real work to src/lib/check-by-hand.ts, where ONE transaction decides. What comes back is a
// short fixed code (and a platform id from a closed list) for the ?m= banner: never a sentence, so a crafted link cannot put words in Spectravo's mouth.
// Each one takes a single FormData (the Next dev server prints an action's arguments to its log; a form's fields are printed as `{}`).
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { editTabText, letMeEdit, markLive, sendAgain, type CheckResult } from "@/lib/check-by-hand";
import { isPlatformId } from "@/platforms/rules";

const text = (f: FormData, name: string) => String(f.get(name) ?? "");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where the person lands: the post's own page, with the code (and the platform, so the banner can name it). */
function back(r: CheckResult): never {
  if (!r.postId) redirect("/?p=not_found");
  const pl = r.platform && isPlatformId(r.platform) ? `&pl=${r.platform}` : "";
  redirect(`/posts/${r.postId}?m=${r.code}${pl}`);
}

function ids(form: FormData): { variantId: string; attemptId: string } | null {
  const variantId = text(form, "variantId");
  const attemptId = text(form, "attemptId");
  return UUID.test(variantId) && UUID.test(attemptId) ? { variantId, attemptId } : null;
}

/** "It is live": the person looked and the post is there. The link is optional and kept only if it is a post link of that platform. */
export async function markLiveAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const i = ids(form);
  if (!i) redirect("/?p=bad_request");
  back(await markLive({ workspaceId: user.workspaceId, ...i, link: form.get("link") }));
}

/** "It is not there: send it again": a new try that the person asked for, after the waiting time and an explicit confirm (both checked by the server). */
export async function sendAgainAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const i = ids(form);
  if (!i) redirect("/?p=bad_request");
  back(await sendAgain({ workspaceId: user.workspaceId, ...i, confirmed: text(form, "confirm") === "yes" }));
}

/** "It is not there: let me edit": nothing is sent, the post becomes Failed and its words can be changed. */
export async function letMeEditAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const i = ids(form);
  if (!i) redirect("/?p=bad_request");
  back(await letMeEdit({ workspaceId: user.workspaceId, ...i }));
}

/** Save the new words of a Failed tab (after "let me edit"). Scheduling it again is the normal button. */
export async function saveEditedTextAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const variantId = text(form, "variantId");
  if (!UUID.test(variantId)) redirect("/?p=bad_request");
  back(
    await editTabText({
      workspaceId: user.workspaceId,
      variantId,
      seenRevision: Number(text(form, "seenRevision")),
      seenText: text(form, "seenText"),
      newText: text(form, "newText"),
    }),
  );
}
