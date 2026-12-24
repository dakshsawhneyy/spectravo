// A tiny fake Bluesky server for tests: speaks just enough XRPC to exercise our provider
// and the publish pipeline over REAL HTTP (so providerFetch, timeouts and dropped
// connections behave like the real thing). Its answers copy what the reference PDS
// really returned when we probed it (see work/builder/m2-report.md): for example,
// asking for an expired token gives HTTP 400 "ExpiredToken", and creating the same
// record key twice gives HTTP 500.
//
// Not shipped: only tests import this file.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type CreateRecordBehavior =
  | "ok"
  | { status: number; body?: unknown; headers?: Record<string, string> } // answer with this, store nothing
  | "drop" // close the connection without answering, store nothing
  | "hang" // never answer, store nothing
  | "store-then-500" // the record IS saved, but the answer is a 500
  | "store-then-drop" // the record IS saved, but the connection breaks before the answer
  | "store-then-hang"; // the record IS saved, but we never answer

export type FakeRequest = { method: string; path: string; authorization: string | null; body: unknown };

/** One post view the public AppView knows (S-283). A field left `undefined` is OMITTED from the answer; `extra` is merged in last (it can overwrite). */
export type PublicPost = {
  likeCount?: unknown;
  replyCount?: unknown;
  repostCount?: unknown;
  quoteCount?: unknown;
  bookmarkCount?: unknown;
  viewCount?: unknown;
  extra?: Record<string, unknown>;
  /** answer with this `uri` instead of the one asked (a server that normalises addresses) */
  uriInAnswer?: string;
  /** put the same post in the answer twice (`true` = identical, an object = fields that differ) */
  duplicate?: boolean | Record<string, unknown>;
};
export type PublicProfile = { followersCount?: unknown; extra?: Record<string, unknown> };
/** a scripted answer of the public host */
export type PublicAnswer = "drop" | "hang" | { status: number; body?: unknown; raw?: string; headers?: Record<string, string>; route?: "getPosts" | "getProfile" };

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

/**
 * Why a record's facets are not acceptable, or null. Checked the way the docs describe them (https://docs.bsky.app/docs/advanced-guides/post-richtext):
 * numbers are UTF-8 byte offsets (start included, end excluded), inside the text, not overlapping; known feature types with their one field.
 */
export function facetProblem(record: { text: string; facets?: unknown }): string | null {
  if (record.facets === undefined) return null;
  if (!Array.isArray(record.facets) || record.facets.length === 0) return "facets must be a non-empty array when present";
  const bytes = Buffer.from(record.text, "utf8");
  let lastEnd = 0;
  for (const f of record.facets as Array<{ index?: { byteStart?: unknown; byteEnd?: unknown }; features?: Array<Record<string, unknown>> }>) {
    const s = f?.index?.byteStart;
    const e = f?.index?.byteEnd;
    if (!Number.isInteger(s) || !Number.isInteger(e)) return "facet index must be two integers";
    if ((s as number) < lastEnd) return "facets overlap or are out of order";
    if ((e as number) <= (s as number) || (e as number) > bytes.length) return `facet range ${s}-${e} is outside the ${bytes.length} bytes of text`;
    // the range must start and end on a character boundary: a continuation byte (10xxxxxx) at either edge means the offset cuts a character in half
    if ((bytes[s as number] & 0xc0) === 0x80 || (((e as number) < bytes.length) && (bytes[e as number] & 0xc0) === 0x80)) return `facet range ${s}-${e} cuts a character in half`;
    if (!Array.isArray(f.features) || f.features.length === 0) return "facet needs features";
    for (const ft of f.features) {
      if (ft.$type === "app.bsky.richtext.facet#link") {
        try {
          const u = new URL(String(ft.uri));
          if (u.protocol !== "http:" && u.protocol !== "https:") return "link uri must be http(s)";
        } catch {
          return "link uri is not a uri";
        }
      } else if (ft.$type === "app.bsky.richtext.facet#mention") {
        if (!/^did:[a-z]+:\S+$/.test(String(ft.did))) return "mention did is not a did";
      } else if (ft.$type === "app.bsky.richtext.facet#tag") {
        if (typeof ft.tag !== "string" || ft.tag.length === 0 || ft.tag.startsWith("#")) return "tag must be text without the #";
        // lexicon facet#tag: maxLength 640 (UTF-8 BYTES) AND maxGraphemes 64, and the real PDS validates known records. Counted here with Buffer / Intl.Segmenter, no app code.
        if (Buffer.byteLength(ft.tag, "utf8") > 640) return "Record/facets/0/features/0/tag must not be longer than 640 bytes";
        if ([...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(ft.tag)].length > 64) return "Record/facets/0/features/0/tag must not be longer than 64 graphemes";
      } else return `unknown facet feature ${String(ft.$type)}`;
    }
    lastEnd = e as number;
  }
  return null;
}
export const fakeJwt = (scope: string, tag: string) => `${b64({ alg: "none" })}.${b64({ scope, tag })}.sig`;

export class FakeBluesky {
  server!: Server;
  url = "";
  readonly did = "did:plc:faketestaccount000000000";
  readonly handle = "fake.test";
  appPassword = "aaaa-bbbb-cccc-dddd";
  mainPassword = "the-main-password";
  /** records saved, by rkey */
  records = new Map<string, string>();
  /** the whole record as received (text, facets, createdAt ...), by rkey (S4b) */
  recordObjects = new Map<string, Record<string, unknown>>();
  /** @handle -> did, for com.atproto.identity.resolveHandle (S4b). A handle not in here is "Unable to resolve handle". */
  handles = new Map<string, string>();
  /** slow answer for resolveHandle */
  resolveDelayMs = 0;
  /** when set, every resolveHandle answer is this status and body (e.g. 500 with a did in it: an error answer must not be trusted) */
  resolveReply: { status: number; body: unknown } | null = null;
  requests: FakeRequest[] = [];
  createRecordBehavior: CreateRecordBehavior = "ok";
  /** slow answer for "ok" (so a test can look at the database while the call is in flight) */
  createRecordDelayMs = 0;
  /** createRecord with an access token in this set answers 400 ExpiredToken. */
  expiredAccess = new Set<string>();
  /** refresh tokens that are valid */
  validRefresh = new Set<string>();
  /** every token ever handed out, so tests can check none of them leaks into logs */
  issued: string[] = [];
  private counter = 0;
  private sockets = new Set<import("node:net").Socket>();

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.onRequest(req, res));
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

  newTokens(scope = "com.atproto.appPass") {
    this.counter += 1;
    const accessJwt = fakeJwt(scope, `access-${this.counter}`);
    const refreshJwt = fakeJwt("com.atproto.refresh", `refresh-${this.counter}`);
    this.validRefresh.add(refreshJwt);
    this.issued.push(accessJwt, refreshJwt);
    return { accessJwt, refreshJwt, did: this.did, handle: this.handle };
  }

  count(path: string): number {
    return this.requests.filter((r) => r.path.startsWith(path)).length;
  }

  private send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  }

  private async onRequest(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: unknown = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = raw;
    }
    const url = new URL(req.url ?? "/", this.url);
    const authorization = (req.headers.authorization as string | undefined) ?? null;
    this.requests.push({ method: req.method ?? "", path: url.pathname + url.search, authorization, body });

    switch (url.pathname) {
      case "/xrpc/com.atproto.server.createSession": {
        const b = body as { identifier?: string; password?: string };
        if (b?.identifier === this.handle && b.password === this.appPassword) return this.send(res, 200, this.newTokens());
        if (b?.identifier === this.handle && b.password === this.mainPassword)
          return this.send(res, 200, this.newTokens("com.atproto.access"));
        return this.send(res, 401, { error: "AuthenticationRequired", message: "Invalid identifier or password" });
      }
      case "/xrpc/com.atproto.server.refreshSession": {
        const token = authorization?.replace(/^Bearer /, "") ?? "";
        if (!this.validRefresh.has(token)) return this.send(res, 400, { error: "InvalidToken", message: "Token could not be verified" });
        return this.send(res, 200, this.newTokens());
      }
      case "/xrpc/com.atproto.identity.resolveHandle": {
        // S4b: who is this @handle? Public, no login needed (the real one answers {did}; an unknown handle is HTTP 400 InvalidRequest "Unable to resolve handle").
        const handle = url.searchParams.get("handle") ?? "";
        const answer = () => {
          if (this.resolveReply) return this.send(res, this.resolveReply.status, this.resolveReply.body);
          const did = this.handles.get(handle);
          if (!did) return this.send(res, 400, { error: "InvalidRequest", message: "Unable to resolve handle" });
          return this.send(res, 200, { did });
        };
        if (this.resolveDelayMs > 0) return void setTimeout(answer, this.resolveDelayMs);
        return answer();
      }
      case "/xrpc/com.atproto.repo.createRecord":
        return this.createRecord(res, authorization, body as { rkey: string; record: { text: string } });
      case "/xrpc/com.atproto.repo.getRecord": {
        const rkey = url.searchParams.get("rkey") ?? "";
        const text = this.records.get(rkey);
        if (text === undefined)
          return this.send(res, 400, { error: "RecordNotFound", message: `Could not locate record: ${rkey}` });
        return this.send(res, 200, {
          uri: `at://${this.did}/app.bsky.feed.post/${rkey}`,
          cid: "bafyfake",
          value: { text },
        });
      }
      case "/elsewhere":
        // Where a redirect points. It answers like an ordinary 400 refusal, so a client
        // that FOLLOWED the redirect would see a "proven failure" (the M-1 trap).
        return this.send(res, 400, { error: "InvalidRequest", message: "you should not be here" });
      case "/xrpc/app.bsky.feed.getPosts":
        return this.afterPublicDelay(() => this.publicGetPosts(res, url));
      case "/xrpc/app.bsky.actor.getProfile":
        return this.afterPublicDelay(() => this.publicGetProfile(res, url));
      default:
        return this.send(res, 404, { error: "MethodNotImplemented", message: "no such method" });
    }
  }

  // ---- S-283: the PUBLIC AppView (analytics reads; no login) ------------------------------------------------------------------------
  // Answers copy what public.api.bsky.app really did when it was probed read-only (design 2.1a table, S-234 / S-253 / S-272 / S-273 runs):
  //   getPosts, 25 addresses: 200 with `posts`; a well-formed address of a deleted post or an unknown DID is simply ABSENT (no notFound list);
  //   26 addresses, a bad record key or a non-at-uri: HTTP 400 for the WHOLE batch; an address in handle form: HTTP 500;
  //   getProfile of an unknown DID: 400 InvalidRequest "Profile not found"; a deactivated / suspended account: 400 AccountDeactivated / AccountTakedown.
  // The address check below is written here on its own (no app code is shared), from the atproto record-key and DID rules.
  /** counts and fields of the post views the public host knows, by at:// address. A count left `undefined` is OMITTED from the answer (a missing field). */
  publicPosts = new Map<string, PublicPost>();
  /** profiles the public host knows, by DID */
  publicProfiles = new Map<string, PublicProfile>();
  /** accounts whose getProfile answers 400 with this error name, by DID */
  publicAccountStates = new Map<string, "deactivated" | "takedown">();
  /** scripted answers for the next public requests (first in, first out); an entry with `route` only fits that route and is kept until it does */
  publicScript: PublicAnswer[] = [];
  /** a hook that may answer a public request itself (called after the script); return undefined for the normal answer */
  publicHook: ((route: "getPosts" | "getProfile", url: URL) => PublicAnswer | undefined) | null = null;

  /** the public requests seen so far (the fake keeps every request in `requests`; these are the two public routes) */
  publicRequests(route?: "getPosts" | "getProfile"): FakeRequest[] {
    const names = route === "getPosts" ? ["/xrpc/app.bsky.feed.getPosts"] : route === "getProfile" ? ["/xrpc/app.bsky.actor.getProfile"] : ["/xrpc/app.bsky.feed.getPosts", "/xrpc/app.bsky.actor.getProfile"];
    return this.requests.filter((r) => names.some((n) => r.path.startsWith(n)));
  }

  /** a slow public host (S-299: a second worker starts while the first one's call is in flight) */
  publicDelayMs = 0;
  private afterPublicDelay(answer: () => void): void {
    if (this.publicDelayMs > 0) setTimeout(answer, this.publicDelayMs);
    else answer();
  }

  private scripted(route: "getPosts" | "getProfile", url: URL): PublicAnswer | undefined {
    const at = this.publicScript.findIndex((a) => a === "drop" || a === "hang" || a.route === undefined || a.route === route);
    if (at >= 0) return this.publicScript.splice(at, 1)[0];
    return this.publicHook?.(route, url);
  }

  private answerPublic(res: ServerResponse, a: PublicAnswer): void {
    if (a === "drop") return void res.socket?.destroy();
    if (a === "hang") return;
    const headers = { "content-type": "application/json", ...(a.headers ?? {}) };
    res.writeHead(a.status, headers);
    res.end(a.raw !== undefined ? a.raw : JSON.stringify(a.body ?? {}));
  }

  private publicGetPosts(res: ServerResponse, url: URL): void {
    const scripted = this.scripted("getPosts", url);
    if (scripted) return this.answerPublic(res, scripted);
    const uris = url.searchParams.getAll("uris");
    if (uris.length > 25) return this.send(res, 400, { error: "InvalidRequest", message: `Params/uris must not have more than 25 elements (got ${uris.length})` });
    const wellFormed = /^at:\/\/(did:[a-z]+:[A-Za-z0-9._:%-]+)\/app\.bsky\.feed\.post\/([A-Za-z0-9._:~-]{1,512})$/;
    for (const u of uris) {
      const m = wellFormed.exec(u);
      if (!m || m[2] === "." || m[2] === "..") {
        // an address whose authority is not a DID (a handle) makes the real server fall over; any other malformed address is a plain 400
        if (/^at:\/\/(?!did:)[^/]+\/app\.bsky\.feed\.post\//.test(u)) return this.send(res, 500, { error: "InternalServerError", message: "Internal Server Error" });
        return this.send(res, 400, { error: "InvalidRequest", message: "Invalid at-uri" });
      }
    }
    const posts: unknown[] = [];
    for (const u of uris) {
      const p = this.publicPosts.get(u);
      if (!p) continue; // absent: deleted, or never existed
      const did = u.slice("at://".length).split("/")[0];
      const view: Record<string, unknown> = {
        uri: p.uriInAnswer ?? u,
        cid: "bafyfakepublic",
        author: { did, handle: "someone.test" },
        record: { $type: "app.bsky.feed.post", text: "a post", createdAt: "2026-12-01T00:00:00.000Z" },
        indexedAt: "2026-12-01T00:00:01.000Z",
        labels: [],
      };
      for (const [k, v] of [["likeCount", p.likeCount], ["replyCount", p.replyCount], ["repostCount", p.repostCount], ["quoteCount", p.quoteCount], ["bookmarkCount", p.bookmarkCount], ["viewCount", p.viewCount]] as const) {
        if (v !== undefined) view[k] = v;
      }
      Object.assign(view, p.extra ?? {});
      posts.push(view);
      if (p.duplicate) posts.push({ ...view, ...(p.duplicate === true ? {} : p.duplicate) });
    }
    return this.send(res, 200, { posts }, { "cache-control": "public, max-age=30" });
  }

  private publicGetProfile(res: ServerResponse, url: URL): void {
    const scripted = this.scripted("getProfile", url);
    if (scripted) return this.answerPublic(res, scripted);
    const actor = url.searchParams.get("actor") ?? "";
    const state = this.publicAccountStates.get(actor);
    if (state === "deactivated") return this.send(res, 400, { error: "AccountDeactivated", message: "Account is deactivated" });
    if (state === "takedown") return this.send(res, 400, { error: "AccountTakedown", message: "Account has been suspended" });
    const prof = this.publicProfiles.get(actor);
    if (!prof) return this.send(res, 400, { error: "InvalidRequest", message: "Profile not found" });
    const body: Record<string, unknown> = { did: actor, handle: "someone.test", followsCount: 3, postsCount: 9, labels: [], ...(prof.extra ?? {}) };
    if (prof.followersCount !== undefined) body.followersCount = prof.followersCount;
    return this.send(res, 200, body);
  }

  private createRecord(
    res: ServerResponse,
    authorization: string | null,
    body: { rkey: string; record: { text: string } },
  ) {
    const token = authorization?.replace(/^Bearer /, "") ?? "";
    if (!authorization) return this.send(res, 401, { error: "AuthMissing", message: "Authentication Required" });
    if (this.expiredAccess.has(token)) return this.send(res, 400, { error: "ExpiredToken", message: "Token has expired" });
    // The lexicon's maxLength for post text is in UTF-8 BYTES (3000). Measured here with Buffer so the
    // fake does not share any counting code with the app. (maxGraphemes 300 is asserted by the tests on
    // what was received.)
    if (Buffer.byteLength(body.record.text, "utf8") > 3000) {
      return this.send(res, 400, { error: "InvalidRequest", message: "Record/text must not be longer than 3000 bytes" });
    }
    // S4b: the fake's OWN sanity check of facets (the real PDS validates the record against the lexicon, tag length in bytes and graphemes included; the app only ignores a facet that points at nothing). It is
    // deliberately strict, so a wrong byte offset in our code fails a test instead of being silently ignored. Measured with Buffer.
    const bad = facetProblem(body.record as { text: string; facets?: unknown });
    if (bad) return this.send(res, 400, { error: "InvalidRequest", message: `Invalid app.bsky.feed.post record: ${bad}` });
    const behavior = this.createRecordBehavior;
    const store = () => {
      if (this.records.has(body.rkey)) return false;
      this.records.set(body.rkey, body.record.text);
      this.recordObjects.set(body.rkey, body.record as Record<string, unknown>);
      return true;
    };
    const ok = () =>
      this.send(res, 200, { uri: `at://${this.did}/app.bsky.feed.post/${body.rkey}`, cid: "bafyfake", validationStatus: "valid" });

    if (behavior === "ok") {
      if (!store()) return this.send(res, 500, { error: "InternalServerError", message: "Internal Server Error" });
      if (this.createRecordDelayMs > 0) return void setTimeout(ok, this.createRecordDelayMs);
      return ok();
    }
    if (behavior === "drop") return res.socket?.destroy();
    if (behavior === "hang") return; // never answer
    if (behavior === "store-then-500") {
      store();
      return this.send(res, 500, { error: "InternalServerError", message: "Internal Server Error" });
    }
    if (behavior === "store-then-drop") {
      store();
      return res.socket?.destroy();
    }
    if (behavior === "store-then-hang") {
      store();
      return;
    }
    return this.send(res, behavior.status, behavior.body ?? { error: "InvalidRequest", message: "nope" }, behavior.headers);
  }
}
