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

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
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
      default:
        return this.send(res, 404, { error: "MethodNotImplemented", message: "no such method" });
    }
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
    const behavior = this.createRecordBehavior;
    const store = () => {
      if (this.records.has(body.rkey)) return false;
      this.records.set(body.rkey, body.record.text);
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
