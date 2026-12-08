// "Connect Bluesky" without the page around it (S-099, F2). The Server Action only checks the session and calls this; what it
// returns is the address the browser is sent to. That makes every branch testable (src/lib/connect-flow.int.test.ts), including the
// one that matters most: after a successful connect, drafts written BEFORE Bluesky existed are bound to it. Without that bind the
// user comes back to "Not connected" on the very draft they connected for.
import { bindPendingTabs, saveConnection } from "@/lib/connections";
import { returnUrl, safeReturnPath } from "@/lib/return-path";
import { CONNECT_ERRORS, normalizeHandle } from "@/providers/bluesky";
import { getProvider } from "@/providers";

export type ConnectInput = { handle: unknown; appPassword: unknown; next: unknown };

/** The address to go to: the connect screen with a short error code (and the return path kept), or on success the draft / the Posts page. */
export async function connectAndReturn(user: { userId: string; workspaceId: string }, input: ConnectInput): Promise<string> {
  // Where to come back to (S-093): only the composer's own addresses are accepted; anything else is dropped.
  const next = safeReturnPath(input.next);
  const nextQ = next ? `&next=${encodeURIComponent(next)}` : "";
  const identifier = normalizeHandle(typeof input.handle === "string" ? input.handle : "");
  const secret = (typeof input.appPassword === "string" ? input.appPassword : "").trim();
  if (!identifier || !secret) return `/?c=empty${nextQ}`;

  // Validate IMMEDIATELY with the real createSession call; nothing is saved if it fails.
  const result = await getProvider("bluesky")!.validate({ identifier, secret });
  if (!result.ok) return `/?c=${encodeURIComponent(result.code in CONNECT_ERRORS ? result.code : "rejected")}${nextQ}`;

  // Only the session tokens are kept (encrypted). The app password itself is dropped here: it is not stored, not logged.
  const connectionId = await saveConnection({
    workspaceId: user.workspaceId,
    userId: user.userId,
    platform: "bluesky",
    credentials: result.credentials,
  });
  // Drafts written before Bluesky was connected now send to it (text and switches untouched).
  await bindPendingTabs(user.workspaceId, "bluesky", connectionId);
  return returnUrl(next, "connected") ?? "/?c=connected";
}
