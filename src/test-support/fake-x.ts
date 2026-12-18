// FakeX: a stand-in for X (api.x.com) that tests talk to over REAL HTTP on 127.0.0.1, in the style of FakeBluesky and FakeOAuthPlatform.
//
// WHAT THIS IS NOT. It is not a recording of X. Nobody has recorded X yet (that is the B0 live check, which Daksh runs himself). Every shape and
// every rule in here is SYNTHETIC: written from X's documentation as the design read it, or from a REPORT, or simply invented to exercise the
// code. The behaviours nobody has seen are named in FAKE_X_WIRES (ids of src/platforms/x/assumptions.json): for each one the fake has a switch in
// `world`, so a test can run once in the world where the assumption holds and once in the world where it does not. A test that passes against
// FakeX therefore proves that OUR code does what we meant, never that X does what we hope. Fixtures made from it are labelled "synthetic".
//
// What it speaks: OAuth token endpoint (authorization code + PKCE + Basic client auth; refresh token SINGLE-USE), revoke, GET /2/users/me,
// GET /2/usage/credits, POST /2/tweets (lost answers, 401/402/403/429/5xx, duplicate-content filter), DELETE /2/tweets/:id, and a timeline
// GET /2/users/:id/tweets with lag, "hidden" tweets, start_time/end_time and owned-read pricing. It also keeps a small money ledger (dollars the
// FAKE would have billed) so a runner can be tested for "what did that step cost".
// Every request is recorded (method, path+query, headers, raw body); every token or secret it hands out is in `issued` for "nothing leaks" greps.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";

/** The assumption ids (src/platforms/x/assumptions.json) this fake hard-wires. Pinned by assumptions.test.ts: a wire must name a real id. */
export const FAKE_X_WIRES = [
  "XA-01", "XA-02", "XA-03", "XA-04", "XA-05", "XA-07", "XA-09", "XA-10", "XA-11", "XA-12", "XA-13", "XA-14", "XA-15", "XA-16", "XA-17", "XA-18", "XA-19", "XA-20", "XA-21",
] as const;

export type FakeAccount = { id: string; username: string; name: string };
export type RecordedRequest = { method: string; url: string; headers: Record<string, string | string[] | undefined>; body: string; at: number };
export type Reply = { status: number; body?: unknown; headers?: Record<string, string>; delayMs?: number };

/** What POST /2/tweets does on the next call(s). "store-then-*" = the tweet IS created but the answer is lost or broken. */
export type PostBehavior =
  | "ok"
  | "drop"
  | "hang"
  | "store-then-500"
  | "store-then-drop"
  | "store-then-hang"
  | "created-without-id"
  | { status: number; body?: unknown; headers?: Record<string, string> };

/** Each field is the answer to one assumption; the default is the world the design hopes for. */
export type World = {
  /** XA-05: the token answer carries `scope` (and it includes tweet.write when `grantWrite`). */
  scopeInTokenResponse: boolean;
  grantWrite: boolean;
  /** XA-03: after one refresh, the OLD refresh token is refused. */
  refreshSingleUse: boolean;
  /** XA-04: the refresh answer carries a new refresh_token. */
  refreshGivesNewRefreshToken: boolean;
  /** XA-09: where the balances sit. */
  creditsShape: "data" | "top";
  creditsAsStrings: boolean;
  /** XA-10: dollars one credits call is billed. */
  creditsCallUsd: number;
  /** S-151 F4 (not an XA wire: a way to run the runner against a LAGGING balance). When a number, GET /2/usage/credits keeps answering it while the real balance falls; null = the balance is current. */
  creditsStaleUsd: number | null;
  /** XA-01 / XA-02: what counts as "with URL". */
  billBareDomainAsUrl: boolean;
  billHttpsLinkAsUrl: boolean;
  /** XA-12 / XA-13: identical text while the first still exists. */
  duplicateFilter: boolean;
  duplicateBodyNamesDuplicate: boolean;
  /** XA-11: a refused post is billed. */
  refusedPostBills: boolean;
  /** XA-14: the timeline HTML-escapes & < > and rewrites links to t.co. */
  timelineEscapesHtml: boolean;
  timelineRewritesLinks: boolean;
  /** XA-15: start_time works as documented (false = the filter is ignored). */
  startTimeWorks: boolean;
  /** XA-16: end_time is accepted (false = 400). */
  endTimeAccepted: boolean;
  /** XA-17: a new tweet is visible after this many ms (fake clock) AND after this many timeline reads. */
  timelineLagMs: number;
  timelineLagReads: number;
  /** XA-18 / XA-19 / prices: synthetic, from the pricing page as read. */
  deleteUsd: number;
  ownedReadUsdPerPost: number;
  postUsd: number;
  postWithUrlUsd: number;
  /** XA-20: POST /2/oauth2/revoke works. */
  revokeWorks: boolean;
  /** XA-21: users/me gives data.id and data.username. */
  usersMeOk: boolean;
};

const DEFAULT_WORLD: World = {
  scopeInTokenResponse: true, grantWrite: true, refreshSingleUse: true, refreshGivesNewRefreshToken: true,
  creditsShape: "data", creditsAsStrings: false, creditsCallUsd: 0, creditsStaleUsd: null,
  billBareDomainAsUrl: true, billHttpsLinkAsUrl: true,
  duplicateFilter: true, duplicateBodyNamesDuplicate: true, refusedPostBills: false,
  timelineEscapesHtml: true, timelineRewritesLinks: true, startTimeWorks: true, endTimeAccepted: true,
  timelineLagMs: 0, timelineLagReads: 0,
  deleteUsd: 0.01, ownedReadUsdPerPost: 0.001, postUsd: 0.015, postWithUrlUsd: 0.2,
  revokeWorks: true, usersMeOk: true,
};

export type Tweet = { id: string; seq: number; text: string; createdAtMs: number; authorId: string; billedUsd: number; reads: number; hidden: boolean };
type Stage = { account: FakeAccount; challenge: string | null; redirectUri: string; used: boolean; at: number };

export class FakeX {
  server!: Server;
  url = "";
  readonly clientId = "fake-x-client-id-0001";
  // built at run time: no secret-shaped literal in the repo (the CI secret scan reads every commit)
  readonly clientSecret = ["fake", "x", "client", "secret", "0001", "0123456789"].join("-");
  readonly account: FakeAccount = { id: "1000000000000000001", username: "fake_poster", name: "Fake Poster" };
  world: World = { ...DEFAULT_WORLD };
  requests: RecordedRequest[] = [];
  /** every token, code, verifier it ever handed out or saw, for the "nothing leaks" greps */
  issued: string[] = [];
  tweets = new Map<string, Tweet>();
  /** what the FAKE would have billed, in dollars: the runner's money numbers are checked against it */
  ledger: Array<{ what: string; usd: number }> = [];
  balanceUsd = 5;
  /** consumed one per POST /2/tweets; empty = "ok" */
  postQueue: PostBehavior[] = [];
  /** a hook for sweeps: the n-th request of the run (1-based, any method) may be answered differently */
  hook: ((n: number, req: RecordedRequest) => Reply | "drop" | "hang" | undefined) | null = null;
  /** how long an authorization code lives (ms of the fake clock): X says 30 s */
  codeLifeMs = 30_000;
  accessLifeMs = 7_200_000;

  private manualNow: number | null = null;
  private seq = 0;
  private codes = new Map<string, Stage>();
  private access = new Map<string, { account: FakeAccount; expiresAt: number; revoked: boolean }>();
  private refresh = new Map<string, { account: FakeAccount; used: boolean }>();
  private sockets = new Set<Socket>();
  private lastCodeVerifier: string | null = null;

  // ---- clock ---------------------------------------------------------------------------------------------------------------------------
  now(): number {
    return this.manualNow ?? Date.now();
  }
  freezeClock(at = Date.now()): void {
    this.manualNow = at;
  }
  advance(ms: number): void {
    this.manualNow = (this.manualNow ?? Date.now()) + ms;
  }

  // ---- life cycle ----------------------------------------------------------------------------------------------------------------------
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

  // ---- test helpers --------------------------------------------------------------------------------------------------------------------
  /** The person pressed "Allow" on X: the browser gets a one-time code. */
  consent(authorizeUrl: string, account: FakeAccount = this.account): { code: string; state: string } {
    const q = new URL(authorizeUrl).searchParams;
    const code = `code-${randomBytes(12).toString("hex")}`;
    this.issued.push(code);
    this.codes.set(code, { account, challenge: q.get("code_challenge"), redirectUri: q.get("redirect_uri") ?? "", used: false, at: this.now() });
    return { code, state: q.get("state") ?? "" };
  }
  /** Skip the browser: a token pair for the fake account, as a finished connect would have saved. */
  issueTokens(): { accessToken: string; refreshToken: string; scope: string } {
    const accessToken = `access-${randomBytes(16).toString("hex")}`;
    const refreshToken = `refresh-${randomBytes(16).toString("hex")}`;
    this.access.set(accessToken, { account: this.account, expiresAt: this.now() + this.accessLifeMs, revoked: false });
    this.refresh.set(refreshToken, { account: this.account, used: false });
    this.issued.push(accessToken, refreshToken);
    return { accessToken, refreshToken, scope: this.scopeString() };
  }
  expireAccessToken(token: string): void {
    const t = this.access.get(token);
    if (t) t.expiresAt = this.now() - 1;
  }
  /** A tweet the account made outside Spectravo (by hand on x.com). */
  addTweet(text: string, opts: { hidden?: boolean; createdAtMs?: number } = {}): Tweet {
    return this.store(text, 0, opts);
  }
  count(method: string, path: string): number {
    return this.requests.filter((r) => r.method === method && r.url.split("?")[0] === path).length;
  }
  get postCount(): number {
    return this.count("POST", "/2/tweets");
  }
  spentUsd(prefix = ""): number {
    return this.ledger.filter((l) => l.what.startsWith(prefix)).reduce((n, l) => n + l.usd, 0);
  }
  lastCodeVerifierSeen(): string | null {
    return this.lastCodeVerifier;
  }

  // ---- internals -----------------------------------------------------------------------------------------------------------------------
  private scopeString(): string {
    return ["tweet.read", ...(this.world.grantWrite ? ["tweet.write"] : []), "users.read", "offline.access"].join(" ");
  }
  private charge(what: string, usd: number): void {
    if (usd === 0) return;
    this.ledger.push({ what, usd });
    this.balanceUsd = Math.round((this.balanceUsd - usd) * 1e6) / 1e6;
  }
  private priceOf(text: string): number {
    const w = this.world;
    if (/https?:\/\//i.test(text)) return w.billHttpsLinkAsUrl ? w.postWithUrlUsd : w.postUsd;
    if (/\b[a-z0-9-]+\.(?:dev|com|org|net|io|app)\b/i.test(text)) return w.billBareDomainAsUrl ? w.postWithUrlUsd : w.postUsd;
    return w.postUsd;
  }
  private store(text: string, billed: number, opts: { hidden?: boolean; createdAtMs?: number } = {}): Tweet {
    this.seq += 1;
    const id = `1860000000000${String(this.seq).padStart(6, "0")}`; // 19 digits, like X's ids (no BigInt: the project targets ES2017)
    const t: Tweet = { id, seq: this.seq, text, createdAtMs: opts.createdAtMs ?? this.now(), authorId: this.account.id, billedUsd: billed, reads: 0, hidden: opts.hidden ?? false };
    this.tweets.set(id, t);
    return t;
  }
  private visible(t: Tweet): boolean {
    if (t.hidden) return false;
    return this.now() - t.createdAtMs >= this.world.timelineLagMs && t.reads >= this.world.timelineLagReads;
  }

  private onRequest(req: IncomingMessage, res: ServerResponse, body: string): void {
    const rec: RecordedRequest = { method: req.method ?? "", url: req.url ?? "", headers: { ...req.headers }, body, at: this.now() };
    this.requests.push(rec);
    const send = (r: Reply) => {
      const go = () => {
        res.writeHead(r.status, { "content-type": "application/json", ...(r.headers ?? {}) });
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
      if (path === "/2/oauth2/token" && req.method === "POST") return this.token(req, body, send);
      if (path === "/2/oauth2/revoke" && req.method === "POST") return this.revoke(req, body, send);
      const who = this.bearer(req);
      if (!who) return send({ status: 401, body: { title: "Unauthorized", type: "about:blank", status: 401, detail: "Unauthorized" } });
      if (path === "/2/users/me" && req.method === "GET") {
        return this.world.usersMeOk ? send({ status: 200, body: { data: { id: who.id, name: who.name, username: who.username } } }) : send({ status: 200, body: { data: { name: who.name } } });
      }
      if (path === "/2/usage/credits" && req.method === "GET") return this.credits(send);
      if (path === "/2/tweets" && req.method === "POST") return this.postTweet(req, res, body, who, send);
      const del = /^\/2\/tweets\/(\d+)$/.exec(path);
      if (del && req.method === "DELETE") return this.deleteTweet(del[1], send);
      const tl = /^\/2\/users\/(\d+)\/tweets$/.exec(path);
      if (tl && req.method === "GET") return this.timeline(tl[1], u.searchParams, who, send);
      send({ status: 404, body: { title: "Not Found", type: "about:blank", status: 404, detail: "not found" } });
    } catch {
      send({ status: 500, body: { title: "Internal Server Error", status: 500 } });
    }
  }

  private bearer(req: IncomingMessage): FakeAccount | null {
    const t = this.access.get(String(req.headers.authorization ?? "").replace(/^Bearer /, ""));
    if (!t || t.revoked || t.expiresAt <= this.now()) return null;
    return t.account;
  }

  private token(req: IncomingMessage, body: string, send: (r: Reply) => void): void {
    const expected = `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString("base64")}`;
    if (String(req.headers.authorization ?? "") !== expected) return send({ status: 401, body: { error: "invalid_client", error_description: "Missing, invalid, or unsupported client authentication" } });
    const form = new URLSearchParams(body);
    const grant = form.get("grant_type");
    const w = this.world;
    const issue = (account: FakeAccount, rotated: boolean) => {
      const accessToken = `access-${randomBytes(16).toString("hex")}`;
      const refreshToken = `refresh-${randomBytes(16).toString("hex")}`;
      this.access.set(accessToken, { account, expiresAt: this.now() + this.accessLifeMs, revoked: false });
      this.issued.push(accessToken);
      const answer: Record<string, unknown> = { token_type: "bearer", access_token: accessToken, expires_in: Math.round(this.accessLifeMs / 1000) };
      if (!rotated || w.refreshGivesNewRefreshToken) {
        this.refresh.set(refreshToken, { account, used: false });
        this.issued.push(refreshToken);
        answer.refresh_token = refreshToken;
      }
      if (w.scopeInTokenResponse) answer.scope = this.scopeString();
      return answer;
    };
    if (grant === "authorization_code") {
      const entry = this.codes.get(form.get("code") ?? "");
      if (!entry || entry.used || this.now() - entry.at > this.codeLifeMs) return send({ status: 400, body: { error: "invalid_grant", error_description: "Value passed for the authorization code was invalid." } });
      if (form.get("redirect_uri") !== entry.redirectUri) return send({ status: 400, body: { error: "invalid_grant", error_description: "redirect_uri mismatch" } });
      if (entry.challenge) {
        const verifier = form.get("code_verifier") ?? "";
        if (createHash("sha256").update(verifier, "ascii").digest("base64url") !== entry.challenge) return send({ status: 400, body: { error: "invalid_grant" } });
        this.issued.push(verifier);
        this.lastCodeVerifier = verifier;
      }
      entry.used = true;
      return send({ status: 200, body: issue(entry.account, false) });
    }
    if (grant === "refresh_token") {
      const old = this.refresh.get(form.get("refresh_token") ?? "");
      if (!old || (w.refreshSingleUse && old.used)) return send({ status: 400, body: { error: "invalid_grant", error_description: "Value passed for the refresh token was invalid." } });
      old.used = true;
      return send({ status: 200, body: issue(old.account, true) });
    }
    send({ status: 400, body: { error: "unsupported_grant_type" } });
  }

  private revoke(req: IncomingMessage, body: string, send: (r: Reply) => void): void {
    const expected = `Basic ${Buffer.from(`${this.clientId}:${this.clientSecret}`).toString("base64")}`;
    const form = new URLSearchParams(body);
    if (!this.world.revokeWorks) return send({ status: 404, body: { title: "Not Found", status: 404 } });
    if (String(req.headers.authorization ?? "") !== expected && form.get("client_id") !== this.clientId) return send({ status: 401, body: { error: "invalid_client" } });
    const t = this.access.get(form.get("token") ?? "");
    if (t) t.revoked = true;
    send({ status: 200, body: { revoked: true } });
  }

  private credits(send: (r: Reply) => void): void {
    const w = this.world;
    this.charge("credits-call", w.creditsCallUsd);
    const fmt = (n: number) => (w.creditsAsStrings ? n.toFixed(6) : Math.round(n * 1e6) / 1e6);
    const total = w.creditsStaleUsd ?? this.balanceUsd;
    const payload = { total_balance: fmt(total), prepaid_balance: fmt(total), free_balance: fmt(0) };
    send({ status: 200, body: w.creditsShape === "data" ? { data: payload } : payload });
  }

  private postTweet(req: IncomingMessage, res: ServerResponse, body: string, who: FakeAccount, send: (r: Reply) => void): void {
    void who;
    let text = "";
    try {
      const j = JSON.parse(body) as { text?: unknown };
      text = typeof j.text === "string" ? j.text : "";
    } catch { /* handled below */ }
    if (!text) return send({ status: 400, body: { title: "Invalid Request", type: "https://api.twitter.com/2/problems/invalid-request", detail: "One or more parameters to your request was invalid." } });
    const behavior = this.postQueue.shift() ?? "ok";
    if (behavior === "drop") return void res.socket?.destroy();
    if (behavior === "hang") return;
    if (typeof behavior === "object") return send(behavior);
    if (this.balanceUsd <= 0) return send({ status: 402, body: { title: "CreditsDepleted", type: "https://api.twitter.com/2/problems/credits-depleted", detail: "Your enrolled account does not have any credits to fulfill this request." } });
    if (this.world.duplicateFilter && [...this.tweets.values()].some((t) => t.text === text && this.now() - t.createdAtMs < 86_400_000)) {
      if (this.world.refusedPostBills) this.charge("refused-post", this.priceOf(text));
      return send({ status: 403, body: { title: "Forbidden", type: "about:blank", status: 403, detail: this.world.duplicateBodyNamesDuplicate ? "You are not allowed to create a Tweet with duplicate content." : "You are not allowed to create this Tweet." } });
    }
    const price = this.priceOf(text);
    const t = this.store(text, price);
    this.charge("post", price);
    const ok = { status: 201, body: { data: { id: t.id, text } } };
    if (behavior === "ok") return send(ok);
    if (behavior === "created-without-id") return send({ status: 201, body: { errors: [{ title: "Some problem", detail: "synthetic" }] } });
    if (behavior === "store-then-500") return send({ status: 500, body: { title: "Internal Server Error", status: 500 } });
    if (behavior === "store-then-drop") return void res.socket?.destroy();
    // store-then-hang: stored, never answered
  }

  private deleteTweet(id: string, send: (r: Reply) => void): void {
    const t = this.tweets.get(id);
    if (!t) return send({ status: 404, body: { title: "Not Found Error", status: 404, detail: "Could not find tweet" } });
    this.tweets.delete(id);
    this.charge("delete", this.world.deleteUsd);
    send({ status: 200, body: { data: { deleted: true } } });
  }

  private timeline(userId: string, q: URLSearchParams, who: FakeAccount, send: (r: Reply) => void): void {
    const w = this.world;
    const bad = (detail: string) => send({ status: 400, body: { title: "Invalid Request", type: "https://api.twitter.com/2/problems/invalid-request", detail } });
    if (userId !== who.id) return send({ status: 403, body: { title: "Forbidden", status: 403, detail: "synthetic: this fake only serves your own timeline" } });
    const max = Number(q.get("max_results") ?? 10);
    if (!Number.isInteger(max) || max < 5 || max > 100) return bad("max_results must be between 5 and 100");
    const parse = (name: string): number | null | undefined => {
      const v = q.get(name);
      if (v === null) return null;
      const ms = Date.parse(v);
      return Number.isFinite(ms) ? ms : undefined; // undefined = not a time
    };
    const start = parse("start_time");
    const end = parse("end_time");
    if (start === undefined || end === undefined) return bad("invalid time");
    if (end !== null && !w.endTimeAccepted) return bad("synthetic: end_time is not accepted");
    // (the "hidden" tweets and the lag are applied below)
    const visible = [...this.tweets.values()].filter((t) => t.authorId === who.id);
    // a read counts for the lag-by-reads switch: every tweet still invisible gets one more read behind it
    const shown = visible
      .filter((t) => this.visible(t))
      .filter((t) => (w.startTimeWorks && start !== null ? t.createdAtMs >= start : true))
      .filter((t) => (end !== null ? t.createdAtMs < end : true))
      .sort((a, b) => b.createdAtMs - a.createdAtMs || b.seq - a.seq)
      .slice(0, max);
    for (const t of visible) t.reads += 1;
    this.charge("timeline-read", shown.length * w.ownedReadUsdPerPost);
    const data = shown.map((t) => this.render(t));
    send({ status: 200, body: { data, meta: { result_count: data.length, ...(data.length ? { newest_id: data[0].id, oldest_id: data[data.length - 1].id } : {}) } } });
  }

  /** XA-14: what the timeline shows for a tweet. */
  private render(t: Tweet) {
    const w = this.world;
    let text = t.text;
    const urls: Array<Record<string, unknown>> = [];
    if (w.timelineRewritesLinks) {
      text = text.replace(/https?:\/\/[^\s]+/g, (m, offset: number) => {
        const short = `https://t.co/${createHash("sha256").update(m).digest("hex").slice(0, 10)}`;
        urls.push({ start: offset, end: offset + short.length, url: short, expanded_url: m, display_url: m.replace(/^https?:\/\//, "") });
        return short;
      });
    }
    if (w.timelineEscapesHtml) text = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return { id: t.id, text, created_at: new Date(t.createdAtMs).toISOString(), edit_history_tweet_ids: [t.id], ...(urls.length ? { entities: { urls } } : {}) };
  }
}
