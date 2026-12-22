"use server";

// Server Actions for the connect page (M5, slice A1). Like every action in this app each one checks the session ITSELF (an action is
// also reachable by a plain POST), and Next.js checks the Origin header on the call (that is the CSRF protection). Nothing here ever
// puts a secret, a token or text from a platform in an address: a refusal travels as one fixed short code (src/lib/oauth/messages.ts).
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { acknowledgeCallback, checkPastedKey, getAppCredentials, isOAuthPlatform, saveAppKeys } from "@/lib/platform-apps";
import { keyMix } from "@/wizard/wizard-model";
import { parseAppBaseUrl, redirectUriFor } from "@/lib/oauth/origin";
import { startOAuth } from "@/lib/oauth/start";
import type { ConnectCode } from "@/lib/oauth/messages";

const text = (f: FormData, name: string) => String(f.get(name) ?? "");
const back = (platform: string, code: ConnectCode) => `/connect/${platform}?e=${code}`;

async function pageOrigin(): Promise<string | null> {
  return (await headers()).get("origin");
}

export async function saveAppKeysAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const platform = text(form, "platform");
  if (!isOAuthPlatform(platform)) redirect("/");
  const clientId = text(form, "clientId");
  const clientSecret = text(form, "clientSecret");
  if (checkPastedKey(clientId) || checkPastedKey(clientSecret)) redirect(back(platform, "bad_keys"));
  // S-169 L3: the same text in both boxes, or a box holding the OTHER saved key: refuse before anything is written. The saved keys are only compared in
  // memory here (never logged, never put in the address); if they cannot be read (a changed ENCRYPTION_KEY) only the same-text check applies.
  let saved: { clientId: string; clientSecret: string } | null = null;
  try {
    saved = await getAppCredentials(user.workspaceId, platform);
  } catch {
    saved = null;
  }
  const mix = keyMix({ clientId, clientSecret }, saved);
  if (mix) redirect(`${back(platform, "bad_keys")}&why=${mix}`);
  const base = parseAppBaseUrl(process.env.APP_BASE_URL);
  if (!base.ok) redirect(back(platform, base.code));
  await saveAppKeys({ workspaceId: user.workspaceId, platform, clientId, clientSecret, redirectUri: redirectUriFor(base.url, platform) });
  redirect(back(platform, "keys_saved"));
}

/** "I changed the callback address in the platform's portal": the saved address becomes the current one, and Connect works again. */
export async function acknowledgeCallbackAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const platform = text(form, "platform");
  if (!isOAuthPlatform(platform)) redirect("/");
  const base = parseAppBaseUrl(process.env.APP_BASE_URL);
  if (!base.ok) redirect(back(platform, base.code));
  await acknowledgeCallback(user.workspaceId, platform, redirectUriFor(base.url, platform));
  redirect(back(platform, "callback_acknowledged"));
}

/** The Connect / Reconnect button. Whether it is a first connect or a reconnect is decided on the server, not by the form. */
export async function startOAuthAction(form: FormData) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const platform = text(form, "platform");
  if (!isOAuthPlatform(platform)) redirect("/");
  const r = await startOAuth({ userId: user.userId, workspaceId: user.workspaceId, platform, pageOrigin: await pageOrigin() });
  if (!r.ok) redirect(back(platform, r.code));
  redirect(r.url);
}
