import { describe, expect, it } from "vitest";
import { buildAuthorizeUrl } from "@/lib/oauth/authorize-url";
import { PLATFORM_HOSTS, READ_HOSTS, platformUrl, readUrl } from "@/lib/oauth/hosts";
import { SSH_TUNNEL_LINES, checkConnectAllowed, isLoopbackHost, openAtLink, parseAppBaseUrl, redirectUriFor } from "@/lib/oauth/origin";
import { codeChallengeS256, hashState, looksLikeState, newCodeVerifier, newState, verifierContext } from "@/lib/oauth/state";
import { CONNECT_CODES, connectMessage } from "@/lib/oauth/messages";

// Slice A1, the pure parts of the OAuth engine: state and PKCE (design 3, 4a), the authorize address (test 44), the callback address and
// the two guards (tests 23, 25, 43), and the fixed platform hosts (test 66).

describe("state and PKCE helpers", () => {
  it("S256 challenge equals the RFC 7636 appendix B vector", () => {
    // verifier and challenge are the published example values from RFC 7636 Appendix B
    expect(codeChallengeS256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("a state is 43 base64url characters and never repeats; its hash is 64 hex and differs from it", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const s = newState();
      expect(s).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(looksLikeState(s)).toBe(true);
      expect(hashState(s)).toMatch(/^[0-9a-f]{64}$/);
      expect(hashState(s)).not.toContain(s);
      seen.add(s);
    }
    expect(seen.size).toBe(500);
  });

  it("a verifier is 43 characters of the RFC 7636 alphabet (length 43-128)", () => {
    for (let i = 0; i < 100; i++) {
      const v = newCodeVerifier();
      expect(v.length).toBeGreaterThanOrEqual(43);
      expect(v.length).toBeLessThanOrEqual(128);
      expect(v).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });

  it("only exactly what newState makes is accepted back from a URL", () => {
    for (const bad of [null, undefined, "", "short", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}!`, `${"a".repeat(42)} `, "../".repeat(15), 12345, ["a".repeat(43)]]) {
      expect(looksLikeState(bad), String(bad)).toBe(false);
    }
  });

  it("the verifier's encryption context is bound to its own state row", () => {
    expect(verifierContext(hashState("x"))).not.toBe(verifierContext(hashState("y")));
    expect(verifierContext("abc")).toBe("oauth_state:abc:verifier");
  });
});

describe("test 44: the authorize address is built with URLSearchParams", () => {
  const base = "https://x.example/authorize";
  it("a Client ID of 'a&b c#' arrives as ONE encoded value (no extra parameter, no fragment)", () => {
    const url = buildAuthorizeUrl({ base, clientId: "a&b c#", redirectUri: "http://127.0.0.1:3000/api/oauth/x/callback", scopes: ["tweet.read", "tweet.write", "offline.access"], state: "S".repeat(43), codeChallenge: "C".repeat(43) });
    expect(url).toBe(
      "https://x.example/authorize?response_type=code&client_id=a%26b%20c%23&redirect_uri=http%3A%2F%2F127.0.0.1%3A3000%2Fapi%2Foauth%2Fx%2Fcallback" +
        `&scope=tweet.read%20tweet.write%20offline.access&state=${"S".repeat(43)}&code_challenge=${"C".repeat(43)}&code_challenge_method=S256`,
    );
    const parsed = new URL(url);
    expect(parsed.hash).toBe("");
    expect(parsed.searchParams.get("client_id")).toBe("a&b c#");
    expect([...parsed.searchParams.keys()]).toEqual(["response_type", "client_id", "redirect_uri", "scope", "state", "code_challenge", "code_challenge_method"]);
  });

  it("scope spaces are %20, never +; a platform without PKCE sends no challenge", () => {
    const url = buildAuthorizeUrl({ base, clientId: "id", redirectUri: "http://127.0.0.1:3000/cb", scopes: ["openid", "profile", "w_member_social"], state: "S".repeat(43), codeChallenge: null });
    expect(url).toContain("scope=openid%20profile%20w_member_social");
    expect(url).not.toContain("+");
    expect(url).not.toContain("code_challenge");
  });

  it("an injection attempt in the redirect address or Client ID cannot add a parameter", () => {
    const url = buildAuthorizeUrl({ base, clientId: "id&scope=admin&state=evil", redirectUri: "http://127.0.0.1:3000/cb&x=1", scopes: ["a"], state: "S".repeat(43), codeChallenge: null });
    const q = new URL(url).searchParams;
    expect(q.getAll("scope")).toEqual(["a"]);
    expect(q.getAll("state")).toEqual(["S".repeat(43)]);
    expect(q.get("x")).toBeNull();
  });
});

describe("tests 23, 25, 43: the callback address and the guards", () => {
  const base = (raw: string) => {
    const p = parseAppBaseUrl(raw);
    if (!p.ok) throw new Error("bad base in test");
    return p.url;
  };

  it("test 25: with or without a trailing slash, the address shown = saved = sent is one string", () => {
    const a = redirectUriFor(base("http://127.0.0.1:3000"), "x");
    const b = redirectUriFor(base("http://127.0.0.1:3000/"), "x");
    expect(a).toBe("http://127.0.0.1:3000/api/oauth/x/callback");
    expect(b).toBe(a);
    expect(a.endsWith("/")).toBe(false);
    expect(redirectUriFor(base("https://spectravo.example.com"), "linkedin")).toBe("https://spectravo.example.com/api/oauth/linkedin/callback");
  });

  it("APP_BASE_URL must be a plain origin: unset, junk, a path, a login or a query are refused", () => {
    expect(parseAppBaseUrl(undefined)).toEqual({ ok: false, code: "no_base_url" });
    expect(parseAppBaseUrl("   ")).toEqual({ ok: false, code: "no_base_url" });
    for (const bad of ["not a url", "ftp://127.0.0.1", "http://127.0.0.1:3000/app", "http://user:pw@127.0.0.1:3000", "http://127.0.0.1:3000?x=1", "http://127.0.0.1:3000/#a", "javascript:alert(1)"]) {
      expect(parseAppBaseUrl(bad), bad).toEqual({ ok: false, code: "bad_base_url" });
    }
  });

  it("test 23: localhost vs 127.0.0.1 blocks Connect and the link rewrites only the host", () => {
    const r = checkConnectAllowed({ appBaseUrl: "http://127.0.0.1:3000", pageOrigin: "http://localhost:3000", env: {} });
    expect(r).toEqual({ ok: false, block: { code: "origin_mismatch", pageOrigin: "http://localhost:3000", appOrigin: "http://127.0.0.1:3000" } });
    expect(openAtLink(base("http://127.0.0.1:3000"), "x")).toBe("http://127.0.0.1:3000/connect/x");
    // same host, different port, is a different origin too
    expect(checkConnectAllowed({ appBaseUrl: "http://127.0.0.1:3000", pageOrigin: "http://127.0.0.1:3001", env: {} }).ok).toBe(false);
    // the matching origin passes
    const ok = checkConnectAllowed({ appBaseUrl: "http://127.0.0.1:3000", pageOrigin: "http://127.0.0.1:3000", env: {} });
    expect(ok.ok).toBe(true);
  });

  it("an origin that cannot be compared is blocked, never waved through", () => {
    for (const bad of [null, "", "not a url"]) {
      const r = checkConnectAllowed({ appBaseUrl: "http://127.0.0.1:3000", pageOrigin: bad, env: {} });
      expect(r.ok, String(bad)).toBe(false);
    }
  });

  it.each(["https://spectravo.example.com", "http://203.0.113.5:3000", "https://192.0.2.7", "http://my-vps:3000"])(
    "test 43: %s is blocked as non_loopback, and only M5_ALLOW_NON_LOOPBACK=1 lifts it",
    (appBaseUrl) => {
      const origin = new URL(appBaseUrl).origin;
      const blocked = checkConnectAllowed({ appBaseUrl, pageOrigin: origin, env: {} });
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) expect(blocked.block.code).toBe("non_loopback");
      for (const wrong of ["0", "true", "yes", "", " 1", "1 "]) {
        expect(checkConnectAllowed({ appBaseUrl, pageOrigin: origin, env: { M5_ALLOW_NON_LOOPBACK: wrong } }).ok, `value ${JSON.stringify(wrong)}`).toBe(false);
      }
      expect(checkConnectAllowed({ appBaseUrl, pageOrigin: origin, env: { M5_ALLOW_NON_LOOPBACK: "1" } }).ok).toBe(true);
    },
  );

  it("test 43: loopback hosts are not affected", () => {
    for (const host of ["http://127.0.0.1:3000", "http://localhost:3000", "http://[::1]:3000"]) {
      expect(checkConnectAllowed({ appBaseUrl: host, pageOrigin: new URL(host).origin, env: {} }).ok, host).toBe(true);
    }
    expect(isLoopbackHost("LOCALHOST")).toBe(true);
    expect(isLoopbackHost("127.0.0.1.evil.example")).toBe(false);
    expect(isLoopbackHost("localhost.evil.example")).toBe(false);
    expect(isLoopbackHost("127.0.0.2")).toBe(false);
  });

  it("the non-loopback sentence and the SSH tunnel lines exist, and every code has a message that names no secret", () => {
    expect(connectMessage("non_loopback", "x")).toMatch(/failed sign-ins are rate limited/);
    expect(SSH_TUNNEL_LINES.length).toBe(3);
    for (const code of CONNECT_CODES) {
      const m = connectMessage(code, "linkedin");
      expect(m, code).toBeTruthy();
    }
    // a code that is not on the list gives nothing (the page then shows no box): crafted ?e= values cannot put words in Spectravo's mouth
    for (const bad of ["constructor", "__proto__", "toString", "<script>", "", "hasOwnProperty"]) expect(connectMessage(bad, "x")).toBeUndefined();
    expect(connectMessage(undefined, "x")).toBeUndefined();
  });
});

describe("test 66: the platform hosts are a fixed table", () => {
  it("builds addresses on the platform's own hosts", () => {
    expect(platformUrl("x", "token", "", {})).toBe("https://api.x.com/2/oauth2/token");
    expect(platformUrl("x", "authorize", "", {})).toBe("https://x.com/i/oauth2/authorize");
    expect(platformUrl("x", "api", "/2/users/me", {})).toBe("https://api.x.com/2/users/me");
    expect(platformUrl("linkedin", "api", "/v2/userinfo", {})).toBe("https://api.linkedin.com/v2/userinfo");
    expect(PLATFORM_HOSTS.linkedin.token).toBe("https://www.linkedin.com/oauth/v2/accessToken");
  });

  it("a path cannot change the host", () => {
    for (const bad of ["//evil.example/x", "https://evil.example/x", "/x@evil.example", "/x\\evil", "x", "/a b", "/a://b"]) {
      expect(() => platformUrl("x", "api", bad, {}), bad).toThrow();
    }
  });

  it("the test base-URL override is ignored unless NODE_ENV is 'test', and then only for a loopback http address", () => {
    const env = { X_BASE_URL: "http://127.0.0.1:9999", LINKEDIN_BASE_URL: "http://127.0.0.1:9998" };
    expect(platformUrl("x", "api", "/2/tweets", { ...env, NODE_ENV: "production" })).toBe("https://api.x.com/2/tweets");
    expect(platformUrl("x", "api", "/2/tweets", { ...env, NODE_ENV: "development" })).toBe("https://api.x.com/2/tweets");
    expect(platformUrl("x", "api", "/2/tweets", { ...env })).toBe("https://api.x.com/2/tweets");
    expect(platformUrl("x", "api", "/2/tweets", { ...env, NODE_ENV: "test" })).toBe("http://127.0.0.1:9999/2/tweets");
    expect(platformUrl("linkedin", "token", "", { ...env, NODE_ENV: "test" })).toBe("http://127.0.0.1:9998/oauth/v2/accessToken");
    // even in a test, a public host or https override is refused
    expect(platformUrl("x", "api", "/2/tweets", { NODE_ENV: "test", X_BASE_URL: "https://evil.example" })).toBe("https://api.x.com/2/tweets");
    expect(platformUrl("x", "api", "/2/tweets", { NODE_ENV: "test", X_BASE_URL: "http://evil.example" })).toBe("https://api.x.com/2/tweets");
    expect(platformUrl("x", "api", "/2/tweets", { NODE_ENV: "test", X_BASE_URL: "http://127.0.0.1.evil.example" })).toBe("https://api.x.com/2/tweets");
  });
});

// S-283 (analytics design test 25, S-234 F2): the public Bluesky read host is a fixed table of its own, with a test-only loopback override.
describe("test 25: the analytics read host is fixed", () => {
  const q = (...uris: string[]) => new URLSearchParams(uris.map((u) => ["uris", u]));
  it("readUrl(\"bluesky\", ...) is the AppView host, with every value in the query string", () => {
    expect(READ_HOSTS.bluesky.appview).toBe("https://public.api.bsky.app");
    expect(readUrl("bluesky", "/xrpc/app.bsky.actor.getProfile", new URLSearchParams({ actor: "did:plc:abcdefghijklmnopqrstuvwx" }), {})).toBe(
      "https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=did%3Aplc%3Aabcdefghijklmnopqrstuvwx",
    );
    expect(readUrl("bluesky", "/xrpc/app.bsky.feed.getPosts", q("at://did:plc:a/app.bsky.feed.post/b", "at://x"), {})).toBe(
      "https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts?uris=at%3A%2F%2Fdid%3Aplc%3Aa%2Fapp.bsky.feed.post%2Fb&uris=at%3A%2F%2Fx",
    );
  });

  it("a value that looks like a host, a scheme or a path start stays a query value: the host never changes", () => {
    for (const evil of ["//evil.example/x", "https://evil.example/", "@evil.example", "evil.example", "\\\\evil", "../../x", "a b?c#d"]) {
      const u = new URL(readUrl("bluesky", "/xrpc/app.bsky.feed.getPosts", new URLSearchParams({ actor: evil, uris: evil }), {}));
      expect(u.origin, evil).toBe("https://public.api.bsky.app");
      expect(u.pathname).toBe("/xrpc/app.bsky.feed.getPosts");
      expect(u.searchParams.get("actor")).toBe(evil);
    }
  });

  it("a path with //, @, a backslash, a scheme, whitespace, ? or # is refused", () => {
    for (const bad of ["//evil.example/x", "https://evil.example/x", "/x@evil.example", "/x\\evil", "x", "/a b", "/a://b", "/x?y=1", "/x#y", ""]) {
      expect(() => readUrl("bluesky", bad, undefined, {}), bad).toThrow();
    }
  });

  it("BLUESKY_APPVIEW_URL is ignored unless NODE_ENV is 'test', and then only for http on 127.0.0.1 / localhost", () => {
    const path = "/xrpc/app.bsky.feed.getPosts";
    const env = { BLUESKY_APPVIEW_URL: "http://127.0.0.1:9999" };
    expect(readUrl("bluesky", path, undefined, { ...env, NODE_ENV: "production" })).toBe(`https://public.api.bsky.app${path}`);
    expect(readUrl("bluesky", path, undefined, { ...env, NODE_ENV: "development" })).toBe(`https://public.api.bsky.app${path}`);
    expect(readUrl("bluesky", path, undefined, { ...env })).toBe(`https://public.api.bsky.app${path}`);
    expect(readUrl("bluesky", path, undefined, { ...env, NODE_ENV: "test" })).toBe(`http://127.0.0.1:9999${path}`);
    expect(readUrl("bluesky", path, undefined, { NODE_ENV: "test", BLUESKY_APPVIEW_URL: "http://localhost:81" })).toBe(`http://localhost:81${path}`);
    for (const bad of ["https://evil.example", "http://evil.example", "http://127.0.0.1.evil.example", "https://127.0.0.1:9999", "http://user@evil.example", "evil.example", "http://[::1]:9"]) {
      expect(readUrl("bluesky", path, undefined, { NODE_ENV: "test", BLUESKY_APPVIEW_URL: bad }), bad).toBe(`https://public.api.bsky.app${path}`);
    }
  });

  it("the Bluesky PDS address (BLUESKY_SERVICE_URL) and the X / LinkedIn overrides change nothing for a read", () => {
    const env = { NODE_ENV: "test", BLUESKY_SERVICE_URL: "http://127.0.0.1:5", X_BASE_URL: "http://127.0.0.1:6", LINKEDIN_BASE_URL: "http://127.0.0.1:7" };
    expect(readUrl("bluesky", "/xrpc/app.bsky.feed.getPosts", undefined, env)).toBe("https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts");
  });

  it("an unknown platform throws", () => {
    expect(() => readUrl("x" as never, "/2/tweets", undefined, {})).toThrow();
  });
});
