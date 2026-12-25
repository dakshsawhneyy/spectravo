"use server";

// The Server Actions behind "AI access" on Settings (S-270; work/builder/mcp-design.md 2.2, 6). The Settings screen itself is a later slice; these
// are the three actions it will call. Like every action in this app they check the session THEMSELVES.
//   * MAKING a token needs the signed-in owner, the password again, and the current 2FA code when 2FA is on (a hijacked session alone must not be able
//     to make a 90-day credential that never meets the second factor). A wrong password or code is counted in the same buckets as a sign-in.
//   * REVOKING one or all tokens needs only the session: it only ever removes access, so a password prompt would slow the panic button and protect
//     nothing (it mirrors "Sign out everywhere").
// The token comes back in the action's RESULT, never as an argument: `next dev` prints Server Action arguments, so every action here takes only a FormData.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { confirmPassword, getCurrentUser, presentedKnownCookie } from "@/lib/auth";
import { clientAddress } from "@/lib/login-limit";
import { createToken, normalizeTokenName, revokeAllTokens, revokeToken, EXPIRY_CHOICES_DAYS, TOKEN_SCOPES } from "@/lib/mcp/tokens";
import { MCP_TOKEN_MESSAGES, type McpTokenState } from "@/lib/mcp/token-messages";
import { twoFactorState } from "@/lib/two-factor";

const text = (f: FormData, name: string) => String(f.get(name) ?? "");
const say = (message: keyof typeof MCP_TOKEN_MESSAGES): McpTokenState => ({ ok: false, message: MCP_TOKEN_MESSAGES[message] });

/** "Make a token": name, scope, days, the password and, when 2FA is on, the code. Returns the plain token once. */
export async function createMcpTokenAction(_prev: McpTokenState, form: FormData): Promise<McpTokenState> {
  const user = await getCurrentUser();
  if (!user) return say("signed_out");
  // Plain mistakes are answered before a password attempt is spent on them.
  const name = normalizeTokenName(text(form, "name"));
  if (name === null) return say("bad_name");
  const scope = text(form, "scope");
  if (!(TOKEN_SCOPES as readonly string[]).includes(scope)) return say("bad_scope");
  const days = Number(text(form, "days"));
  if (!(EXPIRY_CHOICES_DAYS as readonly number[]).includes(days)) return say("bad_expiry");
  // 2FA on: the code is checked in the same attempt as the password. Off or half set up: password only (login does not ask for a code then either).
  const on = (await twoFactorState(user.userId, user.workspaceId)) === "on";
  const pw = await confirmPassword(user.email, text(form, "password"), clientAddress(await headers()), on ? text(form, "code") : undefined, await presentedKnownCookie());
  if (!pw.ok) return say(pw.why === "locked" ? "locked" : pw.why === "bad_code" ? "bad_code" : "wrong_password");
  const r = await createToken({ workspaceId: user.workspaceId, userId: user.userId, name, scope, expiryDays: days });
  if (!r.ok) return say(r.reason === "too_many" ? "too_many" : r.reason === "no_user" ? "signed_out" : r.reason);
  const c = r.created;
  return { ok: true, message: MCP_TOKEN_MESSAGES.created, token: c.token, created: { id: c.id, name: c.name, prefix: c.prefix, scope: c.scope, expiresAt: c.expiresAt.toISOString() } };
}

/** "Revoke" one token (its id in the form). The session is the only check. */
export async function revokeMcpTokenAction(form: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  await revokeToken(user.workspaceId, user.userId, text(form, "id"));
}

/** "Revoke all". The session is the only check. */
export async function revokeAllMcpTokensAction(): Promise<void> {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  await revokeAllTokens(user.workspaceId, user.userId);
}
