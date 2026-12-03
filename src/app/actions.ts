"use server";

// Server Actions: what the forms on the page call. Next.js checks the Origin header on
// every Server Action call (its CSRF protection). Server Actions are also reachable
// by a plain POST, so EVERY action below checks the session itself.
import { redirect } from "next/navigation";
import { checkLogin, checkNewPassword, createFirstUser, endSession, getCurrentUser, hasAnyUser, startSession } from "@/lib/auth";
import { saveConnection } from "@/lib/connections";
import { getPool } from "@/lib/db";
import { postNow } from "@/lib/post-now";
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

// ---- post now -----------------------------------------------------------------------------

export async function postNowAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const clientRequestId = text(form, "clientRequestId");
  if (!/^[0-9a-f-]{36}$/i.test(clientRequestId)) redirect("/?p=bad_request");

  const conn = await getPool().query(
    "select id from connections where workspace_id = $1 and platform = 'bluesky' order by created_at limit 1",
    [user.workspaceId],
  );
  if (conn.rowCount === 0) redirect("/?p=no_connection");

  const result = await postNow({
    workspaceId: user.workspaceId,
    userId: user.userId,
    connectionId: conn.rows[0].id as string,
    clientRequestId,
    text: text(form, "text"),
  });
  if (!result.ok) redirect(`/?p=${result.code}`);
  redirect(`/posts/${result.postId}`);
}
