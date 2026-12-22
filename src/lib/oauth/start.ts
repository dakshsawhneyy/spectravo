// "Connect X / LinkedIn": everything the Connect button does BEFORE the browser leaves for the platform (design 4a step 2, 4c, 4d).
//
// The Server Action (src/app/connect/actions.ts) only reads the session and the Origin header and calls this, so every branch can be
// tested without a browser. The person's choice of "connect" or "reconnect" is never read: whether this is a first connect or a reconnect
// is decided here from the database (one connection per platform, D10), and the form cannot override it.
import { getPool } from "@/lib/db";
import { getAppCredentials, isOAuthPlatform } from "@/lib/platform-apps";
import { buildAuthorizeUrl } from "@/lib/oauth/authorize-url";
import type { ConnectCode } from "@/lib/oauth/messages";
import { checkConnectAllowed, redirectUriFor } from "@/lib/oauth/origin";
import { createState } from "@/lib/oauth/state-store";
import { codeChallengeS256 } from "@/lib/oauth/state";
import { getProvider } from "@/providers";
import type { Provider } from "@/providers/types";

export type StartDeps = {
  providerFor?: (platform: string) => Provider | null;
  appBaseUrl?: string | undefined;
  env?: Record<string, string | undefined>;
  now?: Date;
};

export type StartResult = { ok: true; url: string } | { ok: false; code: ConnectCode };

export async function startOAuth(
  input: { userId: string; workspaceId: string; platform: string; pageOrigin: string | null },
  deps: StartDeps = {},
): Promise<StartResult> {
  const { platform } = input;
  if (!isOAuthPlatform(platform)) return { ok: false, code: "unavailable" };
  const env = deps.env ?? process.env;

  const allowed = checkConnectAllowed({ appBaseUrl: "appBaseUrl" in deps ? deps.appBaseUrl : env.APP_BASE_URL, pageOrigin: input.pageOrigin, env });
  if (!allowed.ok) return { ok: false, code: allowed.block.code };

  const oauth = (deps.providerFor ?? getProvider)(platform)?.oauth;
  if (!oauth) return { ok: false, code: "unavailable" };

  let app;
  try {
    app = await getAppCredentials(input.workspaceId, platform);
  } catch {
    return { ok: false, code: "keys" }; // saved keys that cannot be decrypted: save them again
  }
  if (!app) return { ok: false, code: "no_app" };

  // The address saved with the keys must be the address we would send now (test 24). If APP_BASE_URL moved, the platform would refuse the callback.
  const redirectUri = redirectUriFor(allowed.base, platform);
  if (app.redirectUri !== redirectUri) return { ok: false, code: "callback_changed" };

  const pool = getPool();
  // First connect or reconnect? Whatever row exists for the platform decides, never the request.
  const existing = await pool.query("select external_account_id from connections where workspace_id = $1 and platform = $2 order by created_at limit 1", [input.workspaceId, platform]);
  const expectedAccountId = (existing.rows[0]?.external_account_id as string | undefined) ?? null;

  const { state, verifier } = await createState(pool, {
    workspaceId: input.workspaceId,
    userId: input.userId,
    platform,
    redirectUri,
    purpose: expectedAccountId ? "reconnect" : "connect",
    expectedAccountId,
    usesPkce: oauth.usesPkce,
    now: deps.now,
  });
  return {
    ok: true,
    url: buildAuthorizeUrl({
      base: oauth.authorizeUrl,
      clientId: app.clientId,
      redirectUri,
      scopes: oauth.scopes,
      state,
      codeChallenge: verifier ? codeChallengeS256(verifier) : null,
    }),
  };
}
