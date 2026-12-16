"use server";

// Server Actions: what the forms on the page call. Next.js checks the Origin header on
// every Server Action call (its CSRF protection). Server Actions are also reachable
// by a plain POST, so EVERY action below checks the session itself.
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { checkNewPassword, createFirstUser, endSession, getCurrentUser, hasAnyUser, presentedKnownCookie, signIn, startSession } from "@/lib/auth";
import { clientAddress, waitMinutes } from "@/lib/login-limit";
import { connectAndReturn } from "@/lib/connect-flow";
import { getPool } from "@/lib/db";
import { moveToScheduled } from "@/lib/move-to-scheduled";
import { cancelVariant } from "@/lib/schedule";

const text = (f: FormData, name: string) => String(f.get(name) ?? "");

// ---- account ---------------------------------------------------------------------------

export async function setupAction(form: FormData) {
  const email = text(form, "email").trim().toLowerCase();
  const password = text(form, "password");
  if (!email.includes("@")) redirect("/?e=bad_email");
  const problem = checkNewPassword(password);
  if (problem) redirect("/?e=weak_password");
  if (await hasAnyUser()) redirect("/?e=already_set_up");
  let ids;
  try {
    ids = await createFirstUser(email, password);
  } catch (err) {
    if ((err as Error).message === "already_set_up") redirect("/?e=already_set_up");
    throw err;
  }
  await startSession(ids.userId, ids.workspaceId);
  redirect("/");
}

export async function loginAction(form: FormData) {
  const address = clientAddress(await headers());
  const r = await signIn(text(form, "email"), text(form, "password"), address, text(form, "code"), await presentedKnownCookie());
  // One sentence for every refusal, whatever the cause: no such email and a wrong password look the same. A lockout says how long to wait.
  if (r.kind === "locked") redirect(`/?e=locked&w=${waitMinutes(r.retryAfterSeconds)}`);
  if (r.kind === "bad") redirect("/?e=bad_login");
  if (r.kind === "need_code") redirect("/?e=need_code"); // said only after a CORRECT password, and only for an account that turned 2FA on
  if (r.kind === "bad_code") redirect("/?e=bad_code");
  await startSession(r.userId, r.workspaceId);
  redirect("/");
}

export async function logoutAction() {
  await endSession();
  redirect("/");
}

// ---- connect Bluesky -----------------------------------------------------------------------

export async function connectBlueskyAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  // All of the logic (return path, validation, saving, binding the drafts written earlier) is in connectAndReturn, so tests can run it.
  redirect(await connectAndReturn(user, { handle: form.get("handle"), appPassword: form.get("appPassword"), next: form.get("next") }));
}

// ---- scheduling (the composer saves and moves; these are the buttons on the post page) -------------------------------
// M4: "Post now" and "Schedule" live in the composer (src/app/compose-actions.ts: saveDraftAction, moveDraftAction). The two
// unstyled forms that used to be on the home page are gone. Everything below acts on a post that already exists. Like every action
// in this file: each one checks the session itself, and every query is limited to the signed-in workspace (a variant id from
// another workspace simply "does not exist" for you).

/** A refusal travels in the URL as short fixed codes only: the code and the platform ids (closed list). */
function refusalQuery(r: { code: string; platforms?: readonly string[] }): string {
  const pl = r.platforms?.length ? `&pl=${r.platforms.join(",")}` : "";
  return `${encodeURIComponent(r.code)}${pl}`;
}

const UUID = /^[0-9a-f-]{36}$/i;

async function postIdOf(variantId: string, workspaceId: string): Promise<string | null> {
  const r = await getPool().query("select post_id from post_variants where id = $1 and workspace_id = $2", [variantId, workspaceId]);
  return (r.rows[0]?.post_id as string | undefined) ?? null;
}

export async function cancelAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const variantId = text(form, "variantId");
  if (!UUID.test(variantId)) redirect("/?p=bad_request");
  const postId = await postIdOf(variantId, user.workspaceId);
  if (!postId) redirect("/?p=not_found");
  const r = await cancelVariant({ workspaceId: user.workspaceId, variantId });
  redirect(`/posts/${postId}?m=${r.ok ? "cancelled" : encodeURIComponent(r.code)}`);
}

/**
 * What the post page showed when the form was drawn: the revision and the exact text of the tab. The server
 * refuses if either changed (design 1b: nothing is scheduled that the screen did not show).
 */
function seenFrom(form: FormData, variantId: string) {
  const revision = Number(text(form, "seenRevision"));
  const main = form.get("seenMain");
  return {
    revision: Number.isInteger(revision) ? revision : -1,
    texts: { [variantId]: text(form, "seenText") },
    mainText: typeof main === "string" ? main : undefined,
  };
}

function choiceFrom(form: FormData): "use_main" | "keep" | undefined {
  const c = text(form, "choice");
  return c === "use_main" || c === "keep" ? c : undefined;
}

/** "Schedule again" (cancelled / missed / failed) and "Change the time" (scheduled): one tab, a new time. */
export async function rescheduleAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const variantId = text(form, "variantId");
  if (!UUID.test(variantId)) redirect("/?p=bad_request");
  const postId = await postIdOf(variantId, user.workspaceId);
  if (!postId) redirect("/?p=not_found");
  const r = await moveToScheduled({
    workspaceId: user.workspaceId,
    scope: { kind: "variant", variantId },
    at: { kind: "local", localDateTime: text(form, "localDateTime"), timeZone: text(form, "timeZone").trim() },
    seen: seenFrom(form, variantId),
    choice: choiceFrom(form),
  });
  const note = r.ok ? (r.when && r.when.kind !== "normal" ? `scheduled_${r.when.kind}` : "scheduled") : refusalQuery(r);
  redirect(`/posts/${postId}?m=${note}`);
}

/** "Post it now": for a missed, cancelled or failed post (a move to this very moment). */
export async function postItNowAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const variantId = text(form, "variantId");
  if (!UUID.test(variantId)) redirect("/?p=bad_request");
  const postId = await postIdOf(variantId, user.workspaceId);
  if (!postId) redirect("/?p=not_found");
  const r = await moveToScheduled({
    workspaceId: user.workspaceId,
    scope: { kind: "variant", variantId },
    at: { kind: "now" },
    seen: seenFrom(form, variantId),
    choice: choiceFrom(form),
  });
  redirect(`/posts/${postId}${r.ok ? "" : `?m=${refusalQuery(r)}`}`);
}

