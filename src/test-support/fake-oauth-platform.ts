// A fake X / LinkedIn for the OAuth engine's tests: a small HTTP server on 127.0.0.1 that speaks just enough OAuth 2.0 (a token endpoint with
// Basic client auth and PKCE S256, and a "who am I" endpoint), plus a TEST provider that talks to it with the real `providerFetch`.
//
// What it is NOT: a recording of X or LinkedIn. The real providers (A2, B1) come after the live checks A0/B0 and bring their own fakes built from
// recorded, scrubbed answers. The shapes here are the generic OAuth 2.0 ones (RFC 6749/7636); nothing in here is a claim about either platform.
// Every outgoing request is recorded (method, path and query, headers, raw body) so tests can prove that no token, secret, code or
// verifier ever travels in a URL, and every token it hands out is listed in `issued` for the "never logged" greps.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { providerFetch } from "@/lib/provider-http";
import type { ExchangeFailure, OAuthHooks, Provider } from "@/providers/types";

export type FakeAccount = { id: string; label: string };
export type TokenBehavior = "ok" | "invalid_grant" | "invalid_client" | "server_error" | "drop" | "hang";

export type RecordedRequest = { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: string };

export class FakeOAuthPlatform {
  server!: Server;
  url = "";
  readonly clientId = "fake-client-id-0001";
  // built at run time: no secret-shaped literal in the repo, the CI secret scan reads every commit (S-135 F1)
  readonly clientSecret = ["fake", "client", "secret", "0001", "0123456789"].join("-");
  requests: RecordedRequest[] = [];
  /** every token / secret value it ever handed out or saw, for the "nothing leaks" greps */
  issued: string[] = [];
  tokenBehavior: TokenBehavior = "ok";
  /** the platform gives a refresh token (X) or not (LinkedIn) */
  givesRefreshToken = true;
  expiresIn = 7200;
  /** when set, the identity endpoint answers this account for ANY token (a person who signed in as someone else) */
  private codes = new Map<string, { account: FakeAccount; challenge: string | null; redirectUri: string; used: boolean }>();
  private tokens = new Map<string, FakeAccount>();
  private sockets = new Set<import("node:net").Socket>();

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => this.onRequest(req, res, Buffer.concat(chunks).toString("utf8")));
    });
    this.server.on("connection", (s) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise((r) => this.server.close(r));
  }

  /** The person pressed "Allow" on the platform as `account`: the platform hands the browser a one-time code. */
  consent(authorizeUrl: string, account: FakeAccount): { code: string; state: string } {
    const q = new URL(authorizeUrl).searchParams;
    const code = `code-${randomBytes(12).toString("hex")}`;
    this.issued.push(code);
    this.codes.set(code, { account, challenge: q.get("code_challenge"), redirectUri: q.get("redirect_uri") ?? "", used: false });
    return { code, state: q.get("state") ?? "" };
  }

  /** The 30 seconds ran out for every code that is still unused. */
  expireCodes(): void {
    for (const c of this.codes.values()) c.used = true;
  }

  countOf(path: string): number {
    return this.requests.filter((r) => r.url.split("?")[0] === path).length;
  }

  private onRequest(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, body: string) {
    this.requests.push({ method: req.method ?? "", url: req.url ?? "", headers: { ...req.headers }, body });
    const path = (req.url ?? "").split("?")[0];
    const json = (status: number, obj: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(obj));
    };
    if (path === "/token" && req.method === "POST") {
      switch (this.tokenBehavior) {
        case "drop":
          return res.socket?.destroy();
        case "hang":
          return;
        case "server_error":
          return json(500, { error: "server_error" });
        case "invalid_client":
          return json(401, { error: "invalid_client" });
        case "invalid_grant":
          return json(400, { error: "invalid_grant" });
      }
      const basic = String(req.headers.authorization ?? "");
      const expected = `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString("base64")}`;
      if (basic !== expected) return json(401, { error: "invalid_client" });
      const form = new URLSearchParams(body);
      const entry = this.codes.get(form.get("code") ?? "");
      if (!entry || entry.used || form.get("grant_type") !== "authorization_code") return json(400, { error: "invalid_grant" });
      if (form.get("redirect_uri") !== entry.redirectUri) return json(400, { error: "invalid_grant" });
      if (entry.challenge) {
        const verifier = form.get("code_verifier") ?? "";
        const got = createHash("sha256").update(verifier, "ascii").digest("base64url");
        if (got !== entry.challenge) return json(400, { error: "invalid_grant" });
        this.issued.push(verifier);
      }
      entry.used = true;
      const access = `access-${randomBytes(16).toString("hex")}`;
      const refresh = `refresh-${randomBytes(16).toString("hex")}`;
      this.tokens.set(access, entry.account);
      this.issued.push(access);
      if (this.givesRefreshToken) this.issued.push(refresh);
      return json(200, {
        token_type: "bearer",
        access_token: access,
        ...(this.givesRefreshToken ? { refresh_token: refresh } : {}),
        expires_in: this.expiresIn,
        scope: "fake.read fake.write",
      });
    }
    if (path === "/me" && req.method === "GET") {
      const account = this.tokens.get(String(req.headers.authorization ?? "").replace(/^Bearer /, ""));
      if (!account) return json(401, { error: "unauthorized" });
      return json(200, { id: account.id, name: account.label });
    }
    return json(404, { error: "not_found" });
  }
}

/** A TEST provider for "x" or "linkedin" that connects through the fake. It declares only what the engine reads. */
export function fakePlatformProvider(platform: "x" | "linkedin", fake: FakeOAuthPlatform, opts: { pkce: boolean; refresh: "rotating" | "none" }): Provider {
  const oauth: OAuthHooks = {
    scopes: ["fake.read", "fake.write"],
    usesPkce: opts.pkce,
    authorizeUrl: `${fake.url}/authorize`,
    async exchangeCode({ app, code, codeVerifier }) {
      const body = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: app.redirectUri });
      if (codeVerifier) body.set("code_verifier", codeVerifier);
      const res = await providerFetch(`${fake.url}/token`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64")}`,
        },
        body: body.toString(),
      });
      const answer = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string };
      if (res.status === 200 && answer.access_token) {
        return { ok: true, tokens: { accessToken: answer.access_token, refreshToken: answer.refresh_token ?? null, expiresInSec: answer.expires_in ?? null, scope: answer.scope ?? null } };
      }
      const failure: ExchangeFailure = res.status === 401 ? "keys" : res.status === 400 && answer.error === "invalid_grant" ? "code_expired" : res.status >= 500 ? "unreachable" : "rejected";
      return { ok: false, failure };
    },
    async fetchIdentity({ accessToken }) {
      const res = await providerFetch(`${fake.url}/me`, { headers: { authorization: `Bearer ${accessToken}` } });
      const answer = (await res.json().catch(() => ({}))) as { id?: string; name?: string };
      if (res.status === 200 && answer.id && answer.name) return { ok: true, identity: { accountId: answer.id, accountLabel: answer.name } };
      return { ok: false, failure: res.status >= 500 ? "unreachable" : "rejected" };
    },
    async selfTest({ accessToken }) {
      const res = await providerFetch(`${fake.url}/me`, { headers: { authorization: `Bearer ${accessToken}` } });
      return [{ ok: res.status === 200, text: res.status === 200 ? "The login works." : "The login was refused." }];
    },
  };
  return {
    platform,
    capabilities: { refresh: opts.refresh, pausesOnExpiry: true, lookupPolicy: "human-only", idempotency: "none", autoResendAfterAbsent: false },
    oauth,
    async validate() {
      return { ok: false, code: "needs_login", message: "Connect through the Connect button." };
    },
    async publish() {
      return { outcome: "failed", code: "not_built", message: "The fake does not publish.", retryable: false };
    },
    async getStatus() {
      return { state: "indeterminate", message: "no lookup" };
    },
    async refresh() {
      return { ok: false, code: "reconnect_needed", message: "no refresh" };
    },
    newPlatformKey: () => randomBytes(8).toString("hex"),
  };
}
