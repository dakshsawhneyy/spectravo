// M5 guard for Bluesky (design 1c, "Bluesky guard" (1)): the exact HTTP requests a Bluesky server receives for connect, publish
// (with link, #tag and @mention facets), publish after a token renewal, renew and lookup. They were RECORDED on the code as it
// was BEFORE any M5 change (main 0252f84) and are saved in golden/bluesky-requests.json. Every later M5 commit must keep them
// byte for byte: a changed header, path, body byte or request order is a failed test.
//
// How it sees the bytes: a small recording proxy sits between the provider and FakeBluesky and keeps the method, the path, every
// header the provider sent (except the random host and the connection bookkeeping) and the RAW body text. Tokens and the one
// timestamp in a record are replaced by placeholders before comparing, so the file holds no token-shaped string.
//
// To re-record on purpose (only when Bluesky itself must change, never for M5): UPDATE_GOLDEN=1 npx vitest run src/providers/bluesky-golden.test.ts
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeBluesky } from "@/test-support/fake-bluesky";
import { blueskyProvider } from "./bluesky";
import type { Credentials } from "./types";

const GOLDEN = path.resolve(__dirname, "golden", "bluesky-requests.json");

type Recorded = { method: string; path: string; headers: Record<string, string>; body: string };

const fake = new FakeBluesky();
let proxy: Server;
const seen: Recorded[] = [];

beforeAll(async () => {
  await fake.start();
  fake.handles.set("friend.test", "did:plc:friend000000000000000000");
  proxy = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (["host", "connection", "keep-alive", "transfer-encoding"].includes(k)) continue;
        headers[k] = Array.isArray(v) ? v.join(", ") : String(v);
      }
      seen.push({ method: req.method ?? "", path: req.url ?? "", headers, body: raw.toString("utf8") });
      const up = httpRequest(fake.url + (req.url ?? ""), { method: req.method, headers: req.headers as IncomingMessage["headers"] }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      });
      up.on("error", () => res.destroy());
      up.end(raw);
    });
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  process.env.BLUESKY_SERVICE_URL = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((r) => proxy.close(r));
  await fake.stop();
});

/** Replace every token the fake handed out and the one clock value, so the file can be compared and committed. */
function normalise(list: Recorded[]): Recorded[] {
  const swap = (s: string) => {
    let out = s;
    fake.issued.forEach((t, i) => {
      out = out.split(t).join(`<token-${i + 1}>`);
    });
    return out.replace(/"createdAt":"[^"]+"/g, '"createdAt":"<time>"');
  };
  return list.map((r) => ({ ...r, headers: Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k, swap(v)])), body: swap(r.body) }));
}

async function scenario(): Promise<Recorded[]> {
  seen.length = 0;
  fake.requests.length = 0;
  const login = await blueskyProvider.validate({ identifier: fake.handle, secret: fake.appPassword });
  if (!login.ok) throw new Error("fake login failed");
  let creds: Credentials = login.credentials;
  const noop = async (next: Credentials) => {
    creds = next;
  };
  // 1. publish with a link, a #tag and an @mention (resolveHandle + createRecord)
  await blueskyProvider.publish({
    credentials: creds,
    text: "Golden post: https://example.com/a?x=1 #devlog hello @friend.test",
    platformKey: "3kgolden000a2",
    onCredentialsRefreshed: noop,
  });
  // 2. plain text, no facets at all (the record must be exactly what it was before facets existed)
  await blueskyProvider.publish({ credentials: creds, text: "Plain golden post", platformKey: "3kgolden000b2", onCredentialsRefreshed: noop });
  // 3. the access token has expired: createRecord, then refreshSession, then createRecord again
  fake.expiredAccess.add(creds.accessToken);
  await blueskyProvider.publish({ credentials: creds, text: "After a renewal", platformKey: "3kgolden000c2", onCredentialsRefreshed: noop });
  // 4. lookup of a post by its key (getRecord), and an explicit renewal
  await blueskyProvider.getStatus({ accountId: creds.accountId, accountLabel: creds.accountLabel, platformKey: "3kgolden000a2" });
  await blueskyProvider.refresh(creds);
  return normalise(seen);
}

describe("Bluesky golden requests (design 1c): the bytes Bluesky receives do not change in M5", () => {
  it("matches the requests recorded before M5 started", async () => {
    const got = await scenario();
    if (process.env.UPDATE_GOLDEN === "1" || !existsSync(GOLDEN)) {
      writeFileSync(GOLDEN, JSON.stringify(got, null, 2) + "\n");
    }
    const want = JSON.parse(readFileSync(GOLDEN, "utf8")) as Recorded[];
    expect(got.map((r) => `${r.method} ${r.path}`)).toEqual(want.map((r) => `${r.method} ${r.path}`));
    expect(got).toEqual(want);
    // and it really is a recording of the whole flow, not an empty file
    expect(want.length).toBeGreaterThanOrEqual(9);
    expect(want.map((r) => r.path.split("?")[0])).toEqual(expect.arrayContaining([
      "/xrpc/com.atproto.server.createSession",
      "/xrpc/com.atproto.identity.resolveHandle",
      "/xrpc/com.atproto.repo.createRecord",
      "/xrpc/com.atproto.server.refreshSession",
      "/xrpc/com.atproto.repo.getRecord",
    ]));
  });

  it("holds no token-shaped string", () => {
    const text = readFileSync(GOLDEN, "utf8");
    expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]{5,}\./);
    expect(text).not.toMatch(/Bearer [A-Za-z0-9._~+/=-]{8,}\b(?<!<token-\d+>)/);
  });
});
