import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  PROVIDER_HTTP_TIMEOUT_MAX_MS,
  PROVIDER_HTTP_TIMEOUT_MS,
  ProviderTimeoutError,
  providerFetch,
} from "./provider-http";

let server: Server;
let base: string;
// Every request the server saw, so tests can prove a redirect was NOT followed.
const seen: { method: string; url: string; body: string }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", body: Buffer.concat(chunks).toString("utf8") });
      const redirect = /^\/redirect-(\d{3})$/.exec(req.url ?? "");
      if (redirect) {
        res.writeHead(Number(redirect[1]), { location: "/elsewhere" });
        res.end();
      } else if (req.url === "/elsewhere") {
        res.writeHead(400, { "content-type": "application/json" });
        res.end('{"error":"InvalidRequest"}');
      } else if (req.url === "/ok") {
        res.end("hello");
      }
      // any other path: never answer (a hung platform)
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe("providerFetch", () => {
  it("default timeout is under 15 s and under the worker drain (20 s)", () => {
    expect(PROVIDER_HTTP_TIMEOUT_MS).toBeLessThan(15_000);
    expect(PROVIDER_HTTP_TIMEOUT_MAX_MS).toBeLessThan(20_000);
  });

  it("returns the response when the platform answers", async () => {
    const res = await providerFetch(`${base}/ok`);
    expect(await res.text()).toBe("hello");
  });

  // Regression guard for the IPv4-only fix: `localhost` can resolve to ::1 first, but
  // our test server listens on 127.0.0.1 only. Forcing family 4 must not break that.
  // (It also passes without the fix, because plain fetch falls back; the fix's real
  // proof is the bsky.social run inside the container, see the fix report.)
  it("reaches a 127.0.0.1-only server through the name `localhost`", async () => {
    const port = new URL(base).port;
    const res = await providerFetch(`http://localhost:${port}/ok`);
    expect(await res.text()).toBe("hello");
  });

  it("throws ProviderTimeoutError when the platform hangs", async () => {
    const started = Date.now();
    await expect(providerFetch(`${base}/hang`, {}, 200)).rejects.toBeInstanceOf(
      ProviderTimeoutError,
    );
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("does not leak the query string (tokens) into the error message", async () => {
    const err = await providerFetch(`${base}/hang?access_token=SECRET`, {}, 100).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderTimeoutError);
    expect((err as Error).message).not.toContain("SECRET");
  });

  it("a caller abort is not reported as a platform timeout", async () => {
    const ctl = new AbortController();
    const p = providerFetch(`${base}/hang`, { signal: ctl.signal }, 5_000);
    ctl.abort();
    const err = await p.catch((e) => e);
    expect(err).not.toBeInstanceOf(ProviderTimeoutError);
  });

  it("refuses a timeout above the maximum", async () => {
    await expect(providerFetch(`${base}/ok`, {}, 60_000)).rejects.toBeInstanceOf(RangeError);
  });

  // M-1: a real 3xx must come back as a 3xx and must NOT be followed. (Following a 307/308
  // would silently re-POST the post body to another URL.)
  it.each([301, 302, 303, 307, 308])("returns a real HTTP %i as-is and never follows it", async (status) => {
    seen.length = 0;
    const res = await providerFetch(`${base}/redirect-${status}`, { method: "POST", body: '{"text":"my post"}' });
    expect(res.status).toBe(status);
    expect(res.headers.get("location")).toBe("/elsewhere");
    // (filter: a request left over from the earlier hanging-server tests can be logged late)
    const mine = seen.filter((s) => s.url.startsWith("/redirect-") || s.url === "/elsewhere");
    expect(mine.map((s) => `${s.method} ${s.url}`)).toEqual([`POST /redirect-${status}`]);
  });

  it("a caller cannot switch redirect-following back on", async () => {
    seen.length = 0;
    const res = await providerFetch(`${base}/redirect-307`, { method: "POST", body: "x", redirect: "follow" });
    expect(res.status).toBe(307);
    expect(seen.some((s) => s.url === "/elsewhere")).toBe(false);
  });
});
