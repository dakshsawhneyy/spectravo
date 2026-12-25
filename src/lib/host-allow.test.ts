import { afterEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { configuredHost, hostRefusedText, isAllowedHost, looksLikeUpstreamName, loopbackPorts, parseHostHeader, proxyHops } from "./host-allow";
import { trustedProxyHops } from "./login-limit";
import { proxy } from "../proxy";

// S-184 item 2: the Host allow-list (DNS rebinding). Every accepted form of the list in src/lib/host-allow.ts and docs/security.md has a
// test here, and so has every way that was thought of to get round it.
const h = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });
const ok = (host: string | undefined, env: Record<string, string | undefined> = {}, extra: Record<string, string> = {}) => isAllowedHost(h({ ...(host === undefined ? {} : { host }), ...extra }), env);

describe("S-184 Host allow-list: the accepted forms", () => {
  it("form 2, no configuration at all: localhost, 127.0.0.1 and [::1] on port 3000 (an SSH tunnel to 3000, docker compose on your machine)", () => {
    for (const host of ["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "LOCALHOST:3000", "Localhost:3000"]) expect(ok(host), host).toBe(true);
  });

  it("form 2: the port the server really listens on (PORT, which Next.js sets itself), SPECTRAVO_PORT (compose) and a port APP_BASE_URL writes out; nothing else", () => {
    expect(ok("localhost:3456", { PORT: "3456" })).toBe(true);
    expect(ok("127.0.0.1:3456", { PORT: "3456" })).toBe(true);
    expect(ok("localhost:3001", { SPECTRAVO_PORT: "3001" })).toBe(true);
    expect(ok("localhost:8080", { APP_BASE_URL: "https://app.example.test" })).toBe(false);
    expect(ok("localhost:8080", { APP_BASE_URL: "http://localhost:8080" })).toBe(true);
    expect(ok("localhost:443", { APP_BASE_URL: "https://app.example.test" })).toBe(false); // S-185 F5: 443 is the public address's port, not a local way in
    expect(ok("127.0.0.1:443", { APP_BASE_URL: "https://app.example.test" })).toBe(false);
    expect(ok("[::1]:443", { APP_BASE_URL: "https://app.example.test" })).toBe(false);
    expect(ok("localhost:443", { APP_BASE_URL: "https://app.example.test:443" })).toBe(false); // written out, the URL still means the default port
    expect(ok("localhost:80", { APP_BASE_URL: "http://app.example.test" })).toBe(false);
    expect(ok("localhost:8443", { APP_BASE_URL: "https://app.example.test:8443" })).toBe(true); // a port the URL WRITES is a local way in (a local proxy on 8443)
    expect(loopbackPorts({ APP_BASE_URL: "https://app.example.test" })).toEqual(["3000"]);
    expect(loopbackPorts({ APP_BASE_URL: "https://app.example.test:8443" })).toEqual(["3000", "8443"]);
    expect(configuredHost("https://app.example.test")?.explicitPort).toBeNull();
    expect(configuredHost("https://app.example.test:8443")?.explicitPort).toBe("8443");
    // PORT replaces the 3000 default, it does not add to it; an unrelated port stays refused
    expect(ok("localhost:3000", { PORT: "3456" })).toBe(false);
    expect(ok("localhost:3457", { PORT: "3456" })).toBe(false);
  });

  it("form 2 needs an explicit port: bare `localhost` is port 80, which is only ours when APP_BASE_URL says so", () => {
    expect(ok("localhost")).toBe(false);
    expect(ok("127.0.0.1")).toBe(false);
    expect(ok("localhost", { APP_BASE_URL: "http://localhost" })).toBe(true); // form 1
  });

  it("form 1: the host of APP_BASE_URL, with its port (name and port both)", () => {
    const env = { APP_BASE_URL: "https://spectravo.example.test" };
    expect(ok("spectravo.example.test", env)).toBe(true);
    expect(ok("SPECTRAVO.Example.TEST", env)).toBe(true);
    expect(ok("spectravo.example.test:443", env)).toBe(true); // the default port written out
    expect(ok("spectravo.example.test:80", env)).toBe(false);
    expect(ok("spectravo.example.test:8443", env)).toBe(false);
    const withPort = { APP_BASE_URL: "http://spectravo.example.test:8080" };
    expect(ok("spectravo.example.test:8080", withPort)).toBe(true);
    expect(ok("spectravo.example.test", withPort)).toBe(false);
    expect(ok("spectravo.example.test:80", withPort)).toBe(false);
    expect(ok("app.example.test", { APP_BASE_URL: "http://app.example.test" })).toBe(true);
    expect(ok("app.example.test:80", { APP_BASE_URL: "http://app.example.test" })).toBe(true);
    expect(ok("[::1]:3000", { APP_BASE_URL: "http://[::1]:3000" })).toBe(true);
  });

  it("form 3: behind your own proxy (TRUSTED_PROXY_HOPS >= 1) the LAST X-Forwarded-Host entry counts when it is the configured host, even if Host is the proxy's upstream name", () => {
    const env = { APP_BASE_URL: "https://spectravo.example.test", TRUSTED_PROXY_HOPS: "1" };
    const via = { "x-forwarded-for": "203.0.113.7" }; // a proxy always writes its own entry (Next.js adds one when a request has none)
    expect(ok("web:3000", env, { ...via, "x-forwarded-host": "spectravo.example.test" })).toBe(true);
    expect(ok("web:3000", env, { ...via, "x-forwarded-host": "spectravo.example.test:443" })).toBe(true);
    expect(ok("web:3000", env, { ...via, "x-forwarded-host": "evil.example, spectravo.example.test" })).toBe(true); // the proxy appended its own entry last
    expect(ok("127.0.0.1:3000", env, { ...via, "x-forwarded-host": "spectravo.example.test" })).toBe(true); // nginx's `proxy_pass http://127.0.0.1:3000`
  });

  // S-185 F6: with hops >= 1, X-Forwarded-Host was believed on ANY request, also one that never went through the proxy (a rebinding page can add the
  // header). Now the request must look like the proxy's: a Host that is the proxy's own upstream name, and as many X-Forwarded-For entries as hops.
  it("form 3 is believed only for a request that looks as if it came through the trusted hop (S-185 F6)", () => {
    const env = { APP_BASE_URL: "https://spectravo.example.test", TRUSTED_PROXY_HOPS: "1" };
    const xfh = { "x-forwarded-host": "spectravo.example.test", "x-forwarded-for": "203.0.113.7" };
    // the Skeptic's repro: the page's own name in Host (it cannot change that) + the header it CAN add
    for (const host of ["evil.example", "evil.example:3000", "rebind.evil.example:3000", "127.0.0.1.evil.example:3000", "1.2.3.4.nip.io:3000", "spectravo.internal:3000", "web.default.svc:3000", "2130706433:3000", "localhost.:3000"]) {
      expect(ok(host, env, xfh), host).toBe(false);
    }
    expect(ok("evil.example", env, { ...xfh, "x-forwarded-host": "evil.example, spectravo.example.test" })).toBe(false);
    // the proxy's own upstream names are fine: a word, an IPv4 address, loopback, an IPv6 literal, in any case
    for (const host of ["web:3000", "Web:3000", "spectravo-web:3000", "web", "localhost:3000", "127.0.0.1:3000", "172.18.0.2:3000", "[::1]:3000", "[fd00::2]:3000"]) {
      expect(ok(host, env, xfh), host).toBe(true);
    }
    // no Host at all is not a proxy talking (HTTP/1.1 requires one)
    expect(ok(undefined, env, xfh)).toBe(false);
    // X-Forwarded-For: at least as many entries as hops (the rule login-limit.ts uses), none = not through the proxy
    expect(ok("web:3000", env, { "x-forwarded-host": "spectravo.example.test" })).toBe(false);
    expect(ok("web:3000", env, { "x-forwarded-host": "spectravo.example.test", "x-forwarded-for": "" })).toBe(false);
    expect(ok("web:3000", env, { "x-forwarded-host": "spectravo.example.test", "x-forwarded-for": " , " })).toBe(false);
    const two = { ...env, TRUSTED_PROXY_HOPS: "2" };
    expect(ok("web:3000", two, xfh)).toBe(false); // one entry, two hops promised
    expect(ok("web:3000", two, { ...xfh, "x-forwarded-for": "198.51.100.1, 203.0.113.7" })).toBe(true);
    // the Host rule itself did not change: the configured name as Host needs no header at all
    expect(ok("spectravo.example.test", env)).toBe(true);
    expect(looksLikeUpstreamName("web")).toBe(true);
    expect(looksLikeUpstreamName("a.b")).toBe(false);
    expect(looksLikeUpstreamName("999.1.1.1")).toBe(true); // shape only: Host parsing and the other rules decide the rest
    expect(looksLikeUpstreamName("1.2.3")).toBe(false);
    expect(looksLikeUpstreamName("-web")).toBe(false);
  });
});

describe("S-184 Host allow-list: what is refused", () => {
  const env = { APP_BASE_URL: "https://spectravo.example.test", PORT: "3000" };

  it("another name (the rebinding attacker's own), however it is written", () => {
    for (const host of ["evil.example", "evil.example:3000", "rebind.example.test:3000", "127.0.0.1.evil.example:3000", "localhost.evil.example:3000", "spectravo.example.test.evil.example", "evilspectravo.example.test", "xspectravo.example.test"]) {
      expect(ok(host, env), host).toBe(false);
    }
  });

  it("a name that only starts or ends like ours, or hides ours inside user info / a path", () => {
    for (const host of ["spectravo.example.test@evil.example", "evil.example@spectravo.example.test", "localhost:3000@evil.example", "evil.example#@localhost:3000", "evil.example/localhost:3000", "localhost:3000/", "localhost:3000 evil.example", "localhost:3000\tevil.example"]) {
      expect(ok(host, env), host).toBe(false);
    }
  });

  it("other loopback-looking addresses and other ports", () => {
    for (const host of ["127.0.0.2:3000", "127.1:3000", "0.0.0.0:3000", "2130706433:3000", "0x7f.0.0.1:3000", "[::ffff:127.0.0.1]:3000", "[::]:3000", "localhost:3001", "localhost:80", "localhost:0", "localhost:65536", "localhost:03000", "localhost:+3000", "localhost:3000:3000"]) {
      expect(ok(host, env), host).toBe(false);
    }
  });

  it("a trailing dot, an empty port, a list of hosts, non-ASCII names, an empty or missing Host", () => {
    for (const host of ["localhost.:3000", "spectravo.example.test.", "localhost:", "localhost:3000, evil.example", "evil.example, localhost:3000", "lоcalhost:3000" /* Cyrillic o */, "localhоst:3000", "", " ", ":3000", "[::1:3000", "::1:3000"]) {
      expect(ok(host, env), JSON.stringify(host)).toBe(false);
    }
    expect(ok(undefined, env)).toBe(false);
  });

  it("X-Forwarded-Host is ignored without TRUSTED_PROXY_HOPS: the attacker's page can set it (it is not a forbidden header), only Host is out of its reach", () => {
    const via = { "x-forwarded-for": "203.0.113.7", "x-forwarded-host": "spectravo.example.test" };
    // both the page's own Host AND an upstream-looking Host: without hops the header alone never counts (each row isolates the hops rule)
    for (const host of ["evil.example:3000", "web:3000"]) {
      expect(ok(host, env, via), host).toBe(false);
      expect(ok(host, { ...env, TRUSTED_PROXY_HOPS: "0" }, via), host).toBe(false);
      expect(ok(host, { ...env, TRUSTED_PROXY_HOPS: "banana" }, via), host).toBe(false);
      expect(ok(host, { ...env, TRUSTED_PROXY_HOPS: "9" }, via), host).toBe(false); // out of range counts as 0
    }
    expect(ok("web:3000", { ...env, TRUSTED_PROXY_HOPS: "1" }, via)).toBe(true); // the control: the same request with one hop is believed
  });

  it("with TRUSTED_PROXY_HOPS the header still has to be the CONFIGURED host: not localhost, not another name, not the first (client-written) entry", () => {
    const withProxy = { ...env, TRUSTED_PROXY_HOPS: "1" };
    const via = { "x-forwarded-for": "203.0.113.7" };
    expect(ok("web:3000", withProxy, { ...via, "x-forwarded-host": "evil.example" })).toBe(false);
    expect(ok("web:3000", withProxy, { ...via, "x-forwarded-host": "localhost:3000" })).toBe(false);
    expect(ok("web:3000", withProxy, { ...via, "x-forwarded-host": "spectravo.example.test, evil.example" })).toBe(false);
    expect(ok("web:3000", withProxy, { ...via, "x-forwarded-host": "spectravo.example.test.evil.example" })).toBe(false);
    expect(ok("web:3000", withProxy, { ...via, "x-forwarded-host": "" })).toBe(false);
    expect(ok("web:3000", withProxy, { ...via })).toBe(false);
    // and without APP_BASE_URL there is nothing for it to match
    expect(ok("web:3000", { TRUSTED_PROXY_HOPS: "1" }, { ...via, "x-forwarded-host": "localhost:3000" })).toBe(false);
  });

  it("an unset or broken APP_BASE_URL adds nothing (and never widens the list); the loopback forms keep the owner able to get in", () => {
    for (const base of [undefined, "", "not a url", "ftp://spectravo.example.test", "javascript:alert(1)", "http://", "//spectravo.example.test"]) {
      expect(ok("spectravo.example.test", { APP_BASE_URL: base }), String(base)).toBe(false);
      expect(ok("localhost:3000", { APP_BASE_URL: base }), String(base)).toBe(true);
    }
    expect(configuredHost("https://user:pw@spectravo.example.test/path?q#f")?.name).toBe("spectravo.example.test"); // path and user info never become part of the host
  });

  it("a wildcard or a '*' in the environment is not a feature", () => {
    expect(ok("evil.example", { APP_BASE_URL: "https://*.example.test" })).toBe(false);
    expect(ok("evil.example:3000", { PORT: "*" })).toBe(false);
    expect(loopbackPorts({ PORT: "*", SPECTRAVO_PORT: "abc" })).toEqual(["3000"]);
  });
});

describe("S-184 Host allow-list: parsing and the small helpers", () => {
  it("parseHostHeader keeps name and port, lower-cased, and returns null for everything that is not exactly that", () => {
    expect(parseHostHeader("Example.COM:8080")).toEqual({ name: "example.com", port: "8080" });
    expect(parseHostHeader("example.com")).toEqual({ name: "example.com", port: null });
    expect(parseHostHeader("[::1]:3000")).toEqual({ name: "[::1]", port: "3000" });
    for (const bad of ["a b", "a@b", "a/b", "a?b", "a#b", "a,b", "a:b", "-", ".a", "a.", "a:99999", "a:0", "a:08"]) expect(parseHostHeader(bad), bad).toBeNull();
    expect(parseHostHeader(null)).toBeNull();
    expect(parseHostHeader(undefined)).toBeNull();
  });

  it("proxyHops reads TRUSTED_PROXY_HOPS exactly like the login limit does (the copy must not drift)", () => {
    for (const v of [undefined, "", "0", "1", "2", "5", "6", "-1", "1.5", "abc", " 1 "]) expect(proxyHops({ TRUSTED_PROXY_HOPS: v }), String(v)).toBe(trustedProxyHops({ TRUSTED_PROXY_HOPS: v }));
  });

  it("the refusal text names the setting and the local address, and holds nothing the request sent", () => {
    const text = hostRefusedText({ PORT: "3000", SPECTRAVO_PORT: "3001" });
    expect(text).toContain("APP_BASE_URL");
    expect(text).toContain("http://localhost:3001");
    expect(text).toContain("http://127.0.0.1:3001");
    expect(text).toContain("TRUSTED_PROXY_HOPS");
  });

  // S-185 F1: the page must not send people to a port that may not be published. PORT is the port INSIDE the container (3000 in the image);
  // `docker compose` publishes SPECTRAVO_PORT on the host, and may not publish 3000 at all.
  it("the refusal text offers the published port only: SPECTRAVO_PORT, never the container's own PORT, and no number at all when it cannot know", () => {
    const compose = hostRefusedText({ PORT: "3000", SPECTRAVO_PORT: "3001", APP_BASE_URL: "http://127.0.0.1:3000" });
    expect(compose).not.toMatch(/:3000\b/);
    expect(compose).toContain("http://localhost:3001");
    const unknown = hostRefusedText({ PORT: "3000", APP_BASE_URL: "http://127.0.0.1:3000" });
    expect(unknown).not.toMatch(/(localhost|127\.0\.0\.1):\d/);
    expect(unknown).toContain("SPECTRAVO_PORT");
    for (const bad of ["abc", "0", "70000", "03001", ""]) expect(hostRefusedText({ SPECTRAVO_PORT: bad }), bad).not.toMatch(/(localhost|127\.0\.0\.1):\d/);
  });

  // S-185 F5: an https APP_BASE_URL implies port 443; nobody opens http://localhost:443, so the page must not say so (and the rule must not accept it)
  it("the refusal page never tells anyone to open http://localhost:443 (or :80), whatever APP_BASE_URL says", () => {
    for (const env of [
      { APP_BASE_URL: "https://spectravo.example.test" },
      { APP_BASE_URL: "https://spectravo.example.test", SPECTRAVO_PORT: "3000" },
      { APP_BASE_URL: "http://spectravo.example.test" },
      { APP_BASE_URL: "https://spectravo.example.test", PORT: "443" },
    ]) {
      const text = hostRefusedText(env);
      expect(text, JSON.stringify(env)).not.toMatch(/:(443|80)\b/);
    }
  });
});

// The same rules, through the real proxy function with real NextRequest objects: what a browser or curl would meet.
describe("S-184 Host allow-list: through src/proxy.ts", () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const k of ["APP_BASE_URL", "PORT", "SPECTRAVO_PORT", "TRUSTED_PROXY_HOPS"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const call = (method: string, host: string | undefined, headers: Record<string, string> = {}, url = "http://localhost:3000/") =>
    proxy(new NextRequest(url, { method, headers: { ...(host === undefined ? {} : { host }), ...headers } }));

  it("a request for an unknown Host is answered 400 with a fixed plain-text page, for GET and POST alike, and nothing it sent is echoed", async () => {
    process.env.APP_BASE_URL = "http://localhost:3000";
    for (const method of ["GET", "POST", "HEAD", "PUT"]) {
      const res = call(method, "rebind.evil.example:3000", { cookie: "spectravo_session=secret-session-value", origin: "http://rebind.evil.example:3000" });
      expect(res.status, method).toBe(400);
      expect(res.headers.get("x-spectravo-refused")).toBe("host_not_allowed");
      expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      const body = await res.text();
      expect(body).toContain("does not answer to this address");
      expect(body).not.toContain("rebind.evil.example");
      expect(body).not.toContain("secret-session-value");
    }
  });

  it("the Host rule comes before the CSRF rule: a cross-site POST to an unknown Host is a 400 (host), not a 403", () => {
    process.env.APP_BASE_URL = "http://localhost:3000";
    const res = call("POST", "evil.example:3000", { origin: "https://evil.example", "sec-fetch-site": "cross-site" });
    expect(res.status).toBe(400);
    expect(res.headers.get("x-spectravo-refused")).toBe("host_not_allowed");
  });

  it("the legitimate forms pass on (the response is Next's 'continue' marker): 127.0.0.1, localhost, the configured domain, a proxy with X-Forwarded-Host", () => {
    process.env.APP_BASE_URL = "https://spectravo.example.test";
    process.env.PORT = "3000";
    process.env.TRUSTED_PROXY_HOPS = "1";
    const cases: [string, string, Record<string, string>][] = [
      ["127.0.0.1:3000", "http://127.0.0.1:3000/", {}],
      ["localhost:3000", "http://localhost:3000/", {}],
      ["[::1]:3000", "http://[::1]:3000/", {}],
      ["spectravo.example.test", "https://spectravo.example.test/", { "x-forwarded-proto": "https" }],
      ["web:3000", "http://web:3000/", { "x-forwarded-host": "spectravo.example.test", "x-forwarded-proto": "https", "x-forwarded-for": "203.0.113.7" }],
    ];
    for (const [host, url, extra] of cases) {
      const res = call("GET", host, extra, url);
      expect(res.status, host).not.toBe(400);
      expect(res.headers.get("x-middleware-next"), host).toBe("1");
    }
  });

  it("S-185 F6 through the proxy: with TRUSTED_PROXY_HOPS=1 a request whose Host is the attacker's own name is refused even with X-Forwarded-Host and X-Forwarded-For set; the proxy's own request passes", async () => {
    process.env.APP_BASE_URL = "https://spectravo.example.test";
    process.env.TRUSTED_PROXY_HOPS = "1";
    const fwd = { "x-forwarded-host": "spectravo.example.test", "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https" };
    for (const evil of ["evil.example", "evil.example:3000", "rebind.evil.example:3000"]) {
      const res = call("GET", evil, fwd, `http://${evil}/`);
      expect(res.status, evil).toBe(400);
      expect(res.headers.get("x-spectravo-refused")).toBe("host_not_allowed");
      expect(await res.text()).not.toContain("evil.example");
    }
    expect(call("GET", "web:3000", fwd, "http://web:3000/").status).not.toBe(400);
  });

  it("an own-origin POST on a legitimate Host still passes (the Host rule did not change the CSRF rule)", () => {
    process.env.APP_BASE_URL = "http://localhost:3000";
    const res = call("POST", "localhost:3000", { origin: "http://localhost:3000" });
    expect(res.status).not.toBe(400);
    expect(res.status).not.toBe(403);
  });

  it("an owner whose APP_BASE_URL is wrong (a typo) is not locked out: localhost on the server's own port still works, and the refusal page tells what to do", async () => {
    process.env.APP_BASE_URL = "https://spectravo.exmaple.test";
    process.env.PORT = "3000";
    process.env.SPECTRAVO_PORT = "3000"; // what the compose file always hands the container
    expect(call("GET", "localhost:3000").status).not.toBe(400);
    const refused = call("GET", "spectravo.example.test", { "x-forwarded-proto": "https" }, "https://spectravo.example.test/");
    expect(refused.status).toBe(400);
    const body = await refused.text();
    expect(body).toContain("http://localhost:3000");
    expect(body).toContain("APP_BASE_URL");
  });

  // S-185 F1, the Skeptic's repro: `SPECTRAVO_PORT=3001 docker compose up` publishes 127.0.0.1:3001 -> container 3000. The container's environment is
  // PORT=3000 (the image), APP_BASE_URL=http://127.0.0.1:3000 (what an older install wrote) and, since the fix, SPECTRAVO_PORT=3001.
  it("host port != container port: the browser's Host 127.0.0.1:3001 / localhost:3001 is answered, 3000 (not published) is not offered and the page names 3001", async () => {
    process.env.APP_BASE_URL = "http://127.0.0.1:3000";
    process.env.PORT = "3000";
    process.env.SPECTRAVO_PORT = "3001";
    for (const host of ["127.0.0.1:3001", "localhost:3001"]) expect(call("GET", host, {}, `http://${host}/`).status, host).not.toBe(400);
    const refused = call("GET", "evil.example:3001", {}, "http://evil.example:3001/");
    expect(refused.status).toBe(400);
    const body = await refused.text();
    expect(body).toContain("http://localhost:3001");
    expect(body).not.toMatch(/:3000\b/);
    // before the fix the container never got SPECTRAVO_PORT: the same Host was a 400 on every page (the owner was locked out)
    delete process.env.SPECTRAVO_PORT;
    expect(call("GET", "127.0.0.1:3001", {}, "http://127.0.0.1:3001/").status).toBe(400);
  });

  it("the matcher runs this rule on every page and route: it skips only the build's own static files (a rebinding page reads pages with GET) and /api/mcp, whose route runs the same rule itself as its first step (S-289 F1; csrf.test.ts pins the list)", async () => {
    const { config } = await import("../proxy");
    const re = new RegExp(`^${config.matcher[0]}$`);
    for (const p of ["/", "/api/health", "/api/export", "/compose", "/security", "/posts/abc", "/week"]) expect(re.test(p), p).toBe(true);
  });

  it("a missing Host header is refused", () => {
    process.env.APP_BASE_URL = "http://localhost:3000";
    expect(call("GET", undefined).status).toBe(400);
  });
});
