// The HTTP side of the OAuth callback (design 4d). Kept apart from the route file so tests can call it with a plain Request.
//
//   * The platform is checked against the closed list FIRST: `/api/oauth/evil/callback` is a 404 before any session, database or
//     provider code runs (test 44: a counting wrapper sees zero database calls).
//   * Every answer is a 303 with a RELATIVE Location built from literals. It is never built from `request.url`, the Host header or
//     X-Forwarded-*: behind a proxy those are what Spectravo distrusts, and the browser keeps the host it is already on.
//   * Nothing about the request is logged: its query holds the one-time `code` and the `state`. Failures log a fixed phrase and the
//     error's NAME only, never its message or object.
//   * `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on every answer, so the callback address never travels on as a Referer.
import { isOAuthPlatform } from "@/lib/platform-apps";
import { handleCallback, type CallbackDeps, type CallbackResult } from "@/lib/oauth/callback";

export type CallbackRouteDeps = CallbackDeps & {
  getUser?: () => Promise<{ userId: string; workspaceId: string } | null>;
  handle?: typeof handleCallback;
};

const SAFE_HEADERS = { "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" } as const;

async function defaultGetUser() {
  const { getCurrentUser } = await import("@/lib/auth");
  return getCurrentUser();
}

export async function callbackResponse(request: Request, platform: string, deps: CallbackRouteDeps = {}): Promise<Response> {
  if (!isOAuthPlatform(platform)) return new Response("Not found", { status: 404, headers: SAFE_HEADERS });

  const q = new URL(request.url).searchParams;
  const input = { platform, code: q.get("code"), state: q.get("state"), error: q.get("error") };

  let result: CallbackResult;
  try {
    const user = await (deps.getUser ?? defaultGetUser)();
    result = await (deps.handle ?? handleCallback)({ ...input, user: user ? { userId: user.userId, workspaceId: user.workspaceId } : null }, deps);
  } catch (err) {
    console.error(`oauth: a callback failed (${(err as { name?: string })?.name ?? "Error"}); nothing was saved`);
    result = { kind: "redirect", location: `/connect/${platform}?e=unreachable` };
  }
  if (result.kind === "not_found") return new Response("Not found", { status: 404, headers: SAFE_HEADERS });
  return new Response(null, { status: 303, headers: { ...SAFE_HEADERS, Location: result.location } });
}
