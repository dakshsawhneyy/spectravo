// FakeLinkedIn: a stand-in for LinkedIn (www.linkedin.com / api.linkedin.com) that tests talk to over REAL HTTP on 127.0.0.1, in the style of
// FakeBluesky, FakeOAuthPlatform and FakeX (so providerFetch's timeout, "drop", "hang" and "redirect" behave like the real thing).
//
// WHAT THIS IS NOT. It is not a recording of LinkedIn. What A0 recorded (18 Dec 2026, work/builder/a0-facts.md) is: POST /rest/posts answers
// 201 with an empty body and the id in the x-restli-id header; DELETE answers 204; reading a post is refused with 403 ACCESS_DENIED;
// userinfo gives `sub`. Everything else here (error bodies, the token endpoint's error names, what a duplicate does) is SYNTHETIC: written
// from the documentation or invented to exercise our code. The behaviours nobody has seen are named in FAKE_LINKEDIN_WIRES (ids of
// linkedin-facts.ts): for each there is a switch, so a test can run in the world where the assumption holds and in the world where it does
// not. A test that passes against this fake proves our code does what we meant, never that LinkedIn does what we hope.
//
// One switch per behaviour of POST /rest/posts (the queue `postQueue`, one entry is used up per POST; an empty queue means "ok"):
//   "ok"                 201, x-restli-id, empty body                                   (A0: recorded)
//   "drop"               the connection is cut BEFORE anything is stored                 (nothing created)
//   "hang"               never answers, nothing stored                                   (nothing created)
//   "store-then-500"     the post IS created, the answer is a 500                        (the lost-answer case)
//   "store-then-409"     the post IS created, the answer is a 409
//   "store-then-drop"    the post IS created, the connection is cut                      (created but the answer is lost)
//   "store-then-hang"    the post IS created, no answer ever
//   "created-without-id" the post IS created, 201 but no x-restli-id header
//   "created-bad-id"     the post IS created, 201 with an x-restli-id that is not a post urn
//   "redirect"           the post IS created, 307 to somewhere else (never followed)
//   {status, body?, headers?}  a refusal, nothing stored (a 400/401/403/422/426/429 case, or any other status)
// and `world.duplicateSend` for "duplicate send" (LA-07, UNKNOWN): an identical second text is created again, or refused with 422.
//
// Every request is recorded (method, path+query, headers, raw body); every token or code it hands out is in `issued` for "nothing leaks" greps.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";

/** The fact ids (src/providers/linkedin-facts.ts) this fake hard-wires. Pinned by linkedin-facts.test.ts: a wire must name a real id. */
export const FAKE_LINKEDIN_WIRES = ["LA-01", "LA-02", "LA-03", "LA-07", "LA-08", "LA-10", "LA-11", "LA-12", "LA-13", "LA-14"] as const;

export type FakeAccount = { sub: string; name: string };
export type RecordedRequest = { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: string };
export type Reply = { status: number; body?: unknown; headers?: Record<string, string>; delayMs?: number };

export type PostBehavior =
  | "ok"
  | "drop"
  | "hang"
  | "store-then-500"
  | "store-then-409"
  | "store-then-drop"
  | "store-then-hang"
  | "created-without-id"
  | "created-bad-id"
  | "redirect"
  | { status: number; body?: unknown; headers?: Record<string, string> };

export type World = {
  /** LA-07 (UNKNOWN): an identical second text while the first exists. */
  duplicateSend: "creates-second" | "refuses-422";
  /** LA-14: the versions this fake accepts; any other Linkedin-Version header answers 426. */
  supportedVersions: string[];
  /** LA-13: userinfo carries `name`. */
  userinfoHasName: boolean;
  /** LA-02: the key under which userinfo carries the member id (the real one is `sub`; a test renames it to see the shape check fire). */
  userinfoIdKey: string;
  /** LA-12: the token answer carries expires_in / a refresh token (the real one has no refresh token). */
  tokenHasExpiresIn: boolean;
  tokenGivesRefreshToken: boolean;
  /** LA-11 / LA-10: error bodies echo what they were sent (a hostile platform: a token or secret inside a message). */
  errorsEchoSecrets: boolean;
  expiresIn: number;
};

const DEFAULT_WORLD: World = {
  duplicateSend: "creates-second",
  supportedVersions: ["202611"],
  userinfoHasName: true,
  userinfoIdKey: "sub",
  tokenHasExpiresIn: true,
  tokenGivesRefreshToken: false,
  errorsEchoSecrets: false,
  expiresIn: 5_184_000,
};

export type StoredPost = { urn: string; seq: number; author: string; commentary: string; visibility: string; version: string; at: number };

export class FakeLinkedIn {
  server!: Server;
  url = "";
  readonly clientId = "fake-li-client-id-0001";
  // built at run time: no secret-shaped literal in the repo (the CI secret scan reads every commit)
  readonly clientSecret = ["fake", "li", "client", "secret", "0001", "0123456789"].join("-");
  readonly account: FakeAccount = { sub: "FakeMember01", name: "Fake Poster" };
  world: World = { ...DEFAULT_WORLD };
  requests: RecordedRequest[] = [];
  /** every token, code it ever handed out or saw, for the "nothing leaks" greps */
  issued: string[] = [];
  posts = new Map<string, StoredPost>();
  /** consumed one per POST /rest/posts; empty = "ok" */
  postQueue: PostBehavior[] = [];
  /** a hook for sweeps: the n-th request of the run (1-based, any method) may be answered differently */
  hook: ((n: number, req: RecordedRequest) => Reply | "drop" | "hang" | undefined) | null = null;

  private seq = 0;
  private codes = new Map<string, { account: FakeAccount; redirectUri: string; used: boolean }>();
  private tokens = new Map<string, { account: FakeAccount; revoked: boolean }>();
  private sockets = new Set<Socket>();

  async start(port = 0): Promise<void> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => this.onRequest(req, res, Buffer.concat(chunks).toString("utf8")));
    });
    this.server.on("connection", (s) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
    });
    await new Promise<void>((r) => this.server.listen(port, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise((r) => this.server.close(r));
  }

  // ---- test helpers ----------------------------------------------------------------------------------------------------------------
  /** The person pressed "Allow" on LinkedIn: the browser gets a one-time code. */
  consent(authorizeUrl: string, account: FakeAccount = this.account): { code: string; state: string } {
    const q = new URL(authorizeUrl).searchParams;
    const code = `code-${randomBytes(12).toString("hex")}`;
    this.issued.push(code);
    this.codes.set(code, { account, redirectUri: q.get("redirect_uri") ?? "", used: false });
    return { code, state: q.get("state") ?? "" };
  }
  /** Skip the browser: a token for the fake account, as a finished connect would have saved. */
  issueToken(account: FakeAccount = this.account): string {
    const t = `access-${randomBytes(16).toString("hex")}`;
    this.tokens.set(t, { account, revoked: false });
    this.issued.push(t);
    return t;
  }
  /** The person revoked the app, or the 60 days ran out: every call with this token answers 401. */
  revokeToken(token: string): void {
    const t = this.tokens.get(token);
    if (t) t.revoked = true;
  }
  count(method: string, path: string): number {
    return this.requests.filter((r) => r.method === method && r.url.split("?")[0] === path).length;
  }
  /** How many times POST /rest/posts was CALLED (the number every "never sent twice" test asserts on). */
  get postCount(): number {
    return this.count("POST", "/rest/posts");
  }
  postsWithText(commentary: string): StoredPost[] {
    return [...this.posts.values()].filter((p) => p.commentary === commentary);
  }
  /** The last POST /rest/posts request body, parsed. */
  lastPostBody(): Record<string, unknown> | null {
    const r = [...this.requests].reverse().find((q) => q.method === "POST" && q.url.split("?")[0] === "/rest/posts");
    if (!r) return null;
    try {
      return JSON.parse(r.body) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  // ---- internals -------------------------------------------------------------------------------------------------------------------
  private store(commentary: string, visibility: string, version: string): StoredPost {
    this.seq += 1;
    const urn = `urn:li:share:7${String(this.seq).padStart(18, "0")}`; // 19 digits after the type, like the share ids A0 saw
    const p: StoredPost = { urn, seq: this.seq, author: `urn:li:person:${this.account.sub}`, commentary, visibility, version, at: Date.now() };
    this.posts.set(urn, p);
    return p;
  }

  private errorBody(status: number, code: string, message: string, secrets: string[]) {
    // LA-10: the shape {status, code, message} is the documented one, NOT recorded.
    const echo = this.world.errorsEchoSecrets ? ` (you sent: ${secrets.join(" ")})` : "";
    return { status, code, message: `${message}${echo}` };
  }

  private onRequest(req: IncomingMessage, res: ServerResponse, body: string): void {
    const rec: RecordedRequest = { method: req.method ?? "", url: req.url ?? "", headers: { ...req.headers }, body };
    this.requests.push(rec);
    const send = (r: Reply) => {
      const go = () => {
        res.writeHead(r.status, { ...(r.body === undefined ? {} : { "content-type": "application/json" }), ...(r.headers ?? {}) });
        res.end(r.body === undefined ? "" : JSON.stringify(r.body));
      };
      if (r.delayMs) setTimeout(go, r.delayMs);
      else go();
    };
    const hooked = this.hook?.(this.requests.length, rec);
    if (hooked === "drop") return void res.socket?.destroy();
    if (hooked === "hang") return;
    if (hooked) return send(hooked);
    const u = new URL(req.url ?? "/", "http://x");
    const path = u.pathname;
    try {
      if (path === "/oauth/v2/accessToken" && req.method === "POST") return this.token(body, send);
      const who = this.bearer(req);
      const secrets = [String(req.headers.authorization ?? "").replace(/^Bearer /, ""), this.clientSecret].filter(Boolean);
      if (path === "/v2/userinfo" && req.method === "GET") {
        if (!who) return send({ status: 401, body: this.errorBody(401, "EMPTY_ACCESS_TOKEN", "Invalid access token", secrets) });
        return send({
          status: 200,
          body: { [this.world.userinfoIdKey]: who.sub, ...(this.world.userinfoHasName ? { name: who.name } : {}), locale: { country: "US", language: "en" } },
        });
      }
      if (path === "/rest/posts" && req.method === "POST") return this.postPosts(req, res, body, who, send, secrets);
      const one = /^\/rest\/posts\/(.+)$/.exec(path);
      if (one && req.method === "GET") {
        // LA-03 (VERIFIED A0): reading our own post is refused, r_member_social is not available.
        return send({ status: 403, body: this.errorBody(403, "ACCESS_DENIED", "Not enough permissions to access: GET /posts/{id}", secrets) });
      }
      if (one && req.method === "DELETE") {
        if (!who) return send({ status: 401, body: this.errorBody(401, "EMPTY_ACCESS_TOKEN", "Invalid access token", secrets) });
        this.posts.delete(decodeURIComponent(one[1]));
        return send({ status: 204 }); // A0: recorded, 204
      }
      send({ status: 404, body: { status: 404, code: "NOT_FOUND", message: "synthetic: no such route in the fake" } });
    } catch {
      send({ status: 500, body: { status: 500, message: "Internal Server Error" } });
    }
  }

  private bearer(req: IncomingMessage): FakeAccount | null {
    const t = this.tokens.get(String(req.headers.authorization ?? "").replace(/^Bearer /, ""));
    return !t || t.revoked ? null : t.account;
  }

  private token(body: string, send: (r: Reply) => void): void {
    const form = new URLSearchParams(body);
    const w = this.world;
    // LA-11 (ASSUMED): the error names.
    if (form.get("client_id") !== this.clientId || form.get("client_secret") !== this.clientSecret) {
      return send({ status: 401, body: { error: "invalid_client", error_description: "Client authentication failed" } });
    }
    const entry = this.codes.get(form.get("code") ?? "");
    if (form.get("grant_type") !== "authorization_code" || !entry || entry.used || form.get("redirect_uri") !== entry.redirectUri) {
      return send({ status: 400, body: { error: "invalid_request", error_description: "synthetic: the code is invalid or already used" } });
    }
    entry.used = true;
    const access = `access-${randomBytes(16).toString("hex")}`;
    this.tokens.set(access, { account: entry.account, revoked: false });
    this.issued.push(access);
    const answer: Record<string, unknown> = { access_token: access, scope: "openid,profile,w_member_social" };
    if (w.tokenHasExpiresIn) answer.expires_in = w.expiresIn;
    if (w.tokenGivesRefreshToken) {
      const r = `refresh-${randomBytes(16).toString("hex")}`;
      this.issued.push(r);
      answer.refresh_token = r;
    }
    send({ status: 200, body: answer });
  }

  private postPosts(req: IncomingMessage, res: ServerResponse, body: string, who: FakeAccount | null, send: (r: Reply) => void, secrets: string[]): void {
    const behavior = this.postQueue.shift() ?? "ok";
    if (behavior === "drop") return void res.socket?.destroy();
    if (behavior === "hang") return;
    if (typeof behavior === "object") {
      const b = behavior.body === undefined ? undefined : behavior.body;
      return send({ status: behavior.status, body: b, headers: behavior.headers });
    }
    if (!who) return send({ status: 401, body: this.errorBody(401, "EMPTY_ACCESS_TOKEN", "Invalid access token", secrets) });
    const version = String(req.headers["linkedin-version"] ?? "");
    if (version === "") return send({ status: 400, body: this.errorBody(400, "VERSION_MISSING", "A version must be present", secrets) });
    if (!this.world.supportedVersions.includes(version)) return send({ status: 426, body: this.errorBody(426, "NONEXISTENT_VERSION", "Requested version is not active", secrets) });
    let j: Record<string, unknown> = {};
    try {
      j = JSON.parse(body) as Record<string, unknown>;
    } catch {
      /* handled below */
    }
    const commentary = typeof j.commentary === "string" ? j.commentary : "";
    if (commentary === "" || j.author !== `urn:li:person:${who.sub}`) return send({ status: 422, body: this.errorBody(422, "UNPROCESSABLE_ENTITY", "synthetic: bad author or empty commentary", secrets) });
    if (j.visibility !== "PUBLIC" && j.visibility !== "CONNECTIONS") return send({ status: 400, body: this.errorBody(400, "INVALID_VALUE", "synthetic: visibility", secrets) });
    if (this.world.duplicateSend === "refuses-422" && this.postsWithText(commentary).length > 0) {
      return send({ status: 422, body: this.errorBody(422, "UNPROCESSABLE_ENTITY", "synthetic: duplicate content", secrets) });
    }
    const p = this.store(commentary, j.visibility, version);
    switch (behavior) {
      case "ok":
        return send({ status: 201, headers: { "x-restli-id": p.urn } });
      case "created-without-id":
        return send({ status: 201 });
      case "created-bad-id":
        return send({ status: 201, headers: { "x-restli-id": "not-a-urn" } });
      case "redirect":
        return send({ status: 307, headers: { location: "https://example.invalid/elsewhere" } });
      case "store-then-500":
        return send({ status: 500, body: { status: 500, message: "Internal Server Error" } });
      case "store-then-409":
        return send({ status: 409, body: this.errorBody(409, "CONFLICT", "synthetic: conflict", secrets) });
      case "store-then-drop":
        return void res.socket?.destroy();
      case "store-then-hang":
        return;
    }
  }
}
