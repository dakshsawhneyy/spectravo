// The callback, in the order of design 4d (X's one-time code lives 30 seconds, so the ORDER matters).
//
//   1. the platform must be x or linkedin (the route answers 404 before this runs, with no database access)
//   2. every answer is a relative address with a fixed short code (see messages.ts): nothing from the platform, nothing from the request
//   3. SESSION before anything else: no session = `login`, and the state is NOT consumed (so signing in and retrying works, and a
//      request with no session can never delete anybody's state)
//   4. consume the state, bound to this user and platform (DELETE ... RETURNING): the CSRF defence
//   5. only now act on `error=` (the person pressed Cancel)
//   6. load the app keys and the PKCE verifier
//   7. exchange the code NOW (the first outbound call)
//   8. ask who signed in
//   9. one connection per platform: a different account is refused and the token just obtained is thrown away unsaved
//  10. save the connection, bind the pending tabs (and, in A3, resume paused posts) in ONE transaction
//  11. optional self-test lines, stored with no secret in them
//
// This code never logs: not the URL, not the query, not an error object. (The callback URL carries `code` and `state`.)
import { getPool } from "@/lib/db";
import { getAppCredentials, isOAuthPlatform } from "@/lib/platform-apps";
import { saveLastCheck, saveOAuthConnection } from "@/lib/connections";
import { consumeState } from "@/lib/oauth/state-store";
import { looksLikeState } from "@/lib/oauth/state";
import type { ConnectCode } from "@/lib/oauth/messages";
import { capabilitiesOf } from "@/providers/capabilities";
import { getProvider } from "@/providers";
import type { Provider } from "@/providers/types";
import type { PoolClient } from "pg";

export type CallbackInput = {
  platform: string;
  code: unknown;
  state: unknown;
  error: unknown;
  /** The signed-in person (from the session cookie), or null. */
  user: { userId: string; workspaceId: string } | null;
};

export type CallbackDeps = {
  providerFor?: (platform: string) => Provider | null;
  now?: () => Date;
  /** Slice A3 plugs "resume the paused posts of this connection" in here; it runs inside the save transaction. */
  afterSave?: (client: PoolClient, connectionId: string) => Promise<void>;
};

export type CallbackResult = { kind: "not_found" } | { kind: "redirect"; location: string };

const MAX_CODE_LENGTH = 2048;

export async function handleCallback(input: CallbackInput, deps: CallbackDeps = {}): Promise<CallbackResult> {
  const { platform } = input;
  if (!isOAuthPlatform(platform)) return { kind: "not_found" }; // 1
  const to = (code: ConnectCode) => ({ kind: "redirect", location: `/connect/${platform}?e=${code}` }) as const; // 2
  const now = deps.now ?? (() => new Date());

  if (!input.user) return to("login"); // 3
  const { userId, workspaceId } = input.user;

  if (!looksLikeState(input.state)) return to("state");
  const consumed = await consumeState(getPool(), { state: input.state, workspaceId, userId, platform, now: now() }); // 4
  if (!consumed) return to("state");

  if (input.error !== undefined && input.error !== null && input.error !== "") return to("denied"); // 5

  if (typeof input.code !== "string" || input.code === "" || input.code.length > MAX_CODE_LENGTH) return to("state");
  const provider = (deps.providerFor ?? getProvider)(platform);
  const oauth = provider?.oauth;
  if (!provider || !oauth) return to("unavailable");

  let app;
  try {
    app = await getAppCredentials(workspaceId, platform); // 6
  } catch {
    return to("keys");
  }
  if (!app) return to("no_app");
  // The exchange must name the same callback address the person was sent away with (the state row's copy).
  const exchangeApp = { ...app, redirectUri: consumed.redirectUri };

  let tokens;
  try {
    const ex = await oauth.exchangeCode({ app: exchangeApp, code: input.code, codeVerifier: consumed.verifier }); // 7
    if (!ex.ok) return to(ex.failure);
    tokens = ex.tokens;
  } catch {
    return to("unreachable"); // never the error object: it can carry request details
  }

  let identity;
  try {
    const who = await oauth.fetchIdentity({ accessToken: tokens.accessToken }); // 8
    if (!who.ok) return to(who.failure);
    identity = who.identity;
  } catch {
    return to("unreachable");
  }

  const issuedAt = now();
  const tokenExpiresAt = tokens.expiresInSec ? new Date(issuedAt.getTime() + tokens.expiresInSec * 1000) : null;
  // A platform with no refresh token (LinkedIn) has a hard end: after it a person must reconnect. One with a rotating refresh token (X) does not.
  const hardExpiresAt = capabilitiesOf(provider).refresh === "none" ? tokenExpiresAt : null;

  const saved = await saveOAuthConnection({
    // 9 + 10
    workspaceId,
    userId,
    platform,
    credentials: {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? "",
      accountId: identity.accountId,
      accountLabel: identity.accountLabel,
    },
    tokenExpiresAt,
    hardExpiresAt,
    scopes: tokens.scope,
    refreshTokenOptional: tokens.refreshToken === null,
    afterSave: deps.afterSave,
  });
  if (!saved.ok) return to(saved.reason);

  if (oauth.selfTest) {
    // 11. A failing self-test never undoes a connect. What is stored is plain lines with every secret value cut out.
    try {
      const lines = await oauth.selfTest({ accessToken: tokens.accessToken, app: exchangeApp });
      await saveLastCheck(saved.connectionId, workspaceId, lines, [
        tokens.accessToken, tokens.refreshToken ?? "", app.clientSecret, input.code, consumed.verifier ?? "", input.state,
      ]);
    } catch {
      // nothing: the connection is saved; the Accounts card will offer "Test my connection"
    }
  }
  return { kind: "redirect", location: `/connect/${platform}?done=1` };
}
