"use server";

// Server Actions: what the forms on the page call. Next.js checks the Origin header on
// every Server Action call (its CSRF protection). Server Actions are also reachable
// by a plain POST, so EVERY action below checks the session itself.
import { redirect } from "next/navigation";
import { checkLogin, checkNewPassword, createFirstUser, endSession, getCurrentUser, hasAnyUser, startSession } from "@/lib/auth";
import { saveConnection } from "@/lib/connections";
import { composeAndMove } from "@/lib/compose";
import { getPool } from "@/lib/db";
import { moveToScheduled } from "@/lib/move-to-scheduled";
import { cancelVariant } from "@/lib/schedule";
import { CONNECT_ERRORS, normalizeHandle } from "@/providers/bluesky";
import { getProvider } from "@/providers";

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
  const who = await checkLogin(text(form, "email").trim().toLowerCase(), text(form, "password"));
  if (!who) redirect("/?e=bad_login");
  await startSession(who.userId, who.workspaceId);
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
  const identifier = normalizeHandle(text(form, "handle"));
  const secret = text(form, "appPassword").trim();
  if (!identifier || !secret) redirect("/?c=empty");

  const provider = getProvider("bluesky")!;
  // Validate IMMEDIATELY with the real createSession call; nothing is saved if it fails.
  const result = await provider.validate({ identifier, secret });
  if (!result.ok) redirect(`/?c=${encodeURIComponent(result.code in CONNECT_ERRORS ? result.code : "rejected")}`);

  // Only the session tokens are kept (encrypted). The app password itself is dropped
  // here: it is not stored, not logged.
  await saveConnection({
    workspaceId: user.workspaceId,
    userId: user.userId,
    platform: "bluesky",
    credentials: result.credentials,
  });
  redirect("/?c=connected");
}

// ---- post now ------------------------------------------------------------------------------
// M4 S3a: the old one-button path is gone. "Post now" and "Schedule" are the same thing as everything else
// that puts a post on the calendar: save the text as a draft, then ONE function (moveToScheduled) moves it.
// These two forms are deliberately unstyled; the real composer comes later (slice S3 UI).

/** A refusal travels in the URL as short fixed codes only: the code and the platform ids (closed list). */
function refusalQuery(r: { code: string; platforms?: readonly string[] }): string {
  const pl = r.platforms?.length ? `&pl=${r.platforms.join(",")}` : "";
  return `${encodeURIComponent(r.code)}${pl}`;
}

export async function postNowAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const clientRequestId = text(form, "clientRequestId");
  if (!/^[0-9a-f-]{36}$/i.test(clientRequestId)) redirect("/?p=bad_request");

  const result = await composeAndMove({
    workspaceId: user.workspaceId,
    userId: user.userId,
    clientRequestId,
    text: text(form, "text"),
    at: { kind: "now" },
  });
  if (!result.ok) redirect(`/?p=${refusalQuery(result)}`);
  redirect(`/posts/${result.postId}`);
}

// ---- schedule, cancel, reschedule (M3) --------------------------------------------------------
// Same rules as above: every action checks the session itself, and every query is limited to the
// signed-in workspace (a variant id from another workspace simply "does not exist" for you).

const UUID = /^[0-9a-f-]{36}$/i;

export async function scheduleAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const clientRequestId = text(form, "clientRequestId");
  if (!UUID.test(clientRequestId)) redirect("/?p=bad_request");

  const result = await composeAndMove({
    workspaceId: user.workspaceId,
    userId: user.userId,
    clientRequestId,
    text: text(form, "text"),
    at: { kind: "local", localDateTime: text(form, "localDateTime"), timeZone: text(form, "timeZone").trim() },
  });
  if (!result.ok) redirect(`/?p=${refusalQuery(result)}`);
  // ?m=... tells the status page to say "scheduled" (and, after a DST adjustment, why the time moved).
  const note = result.when && result.when.kind !== "normal" ? `scheduled_${result.when.kind}` : "scheduled";
  redirect(`/posts/${result.postId}?m=${note}`);
}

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

