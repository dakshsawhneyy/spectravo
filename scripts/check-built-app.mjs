// Checks that need the REAL built app (tests 62f, 77b and the live half of 63):
//
//   62f  Build with canary values for ENCRYPTION_KEY, DATABASE_URL and a fake client secret in the environment, then look for
//        them inside .next/static (the files a browser downloads) AND .next/server (prerendered pages the server serves, plus
//        the standalone copy): 0 hits. A self-test per directory first proves the search works there.
//   77b  Start `npm start`, then prove it listens on 127.0.0.1 only: a connection to 127.0.0.1 works, a connection to this
//        machine's other address is refused (the startup line is read as well).
//   63   The running server sends the baseline security headers on pages, 404s and API routes, and Cache-Control: no-store on
//        /connect/* and the OAuth callback.
//
// Usage:  node scripts/check-built-app.mjs            (builds, then checks)
//         node scripts/check-built-app.mjs --no-build (reuse the existing .next, it must have been built with the canaries:
//                                                      use only for quick local re-runs of the bind check)
// Exit code 0 = all passed. No value of a secret is ever printed.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import http from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listensOnLoopbackOnly, localListenAddresses } from "./lib/ss-bind.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const skipBuild = process.argv.includes("--no-build");

let failures = 0;
function check(name, ok, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

const hex = (n) => randomBytes(n).toString("hex");
const canary = {
  ENCRYPTION_KEY: `CANARY${hex(20)}`,
  // the scheme is interpolated, so this file stores no complete database-URL pattern
  DATABASE_URL: `${"postgres"}://canaryuser:CANARY${hex(12)}@canary-host.invalid:5432/canary`,
  M5_CLIENT_SECRET: `CANARY${hex(20)}`,
};
// The part of each canary that would show up if the value leaked (the URL is split, so a bundled host or password alone counts).
const needles = [canary.ENCRYPTION_KEY, canary.M5_CLIENT_SECRET, canary.DATABASE_URL.split("@")[0].split(":")[2], "canary-host.invalid"];

function walkFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
}
function countHits(dir) {
  let hits = 0;
  let files = 0;
  for (const f of walkFiles(dir)) {
    files++;
    const text = readFileSync(f).toString("latin1");
    for (const n of needles) if (text.includes(n)) hits++;
  }
  return { hits, files };
}

// ---- 62f ------------------------------------------------------------------------------------------------------
if (!skipBuild) {
  console.log("building with canary secrets in the environment (this takes a minute)...");
  const build = spawnSync(npm, ["run", "build"], { cwd: root, env: { ...process.env, ...canary, NEXT_TELEMETRY_DISABLED: "1" }, encoding: "utf8", shell: process.platform === "win32" });
  check("62f: npm run build succeeds with the canaries set", build.status === 0, `exit ${build.status}`);
  if (build.status !== 0) {
    console.log((build.stdout + build.stderr).split("\n").slice(-15).join("\n"));
    process.exit(1);
  }
}
// The rule is "no server secret is reachable from the browser" (S-092 R6). Two places can hand a value to a browser:
//   .next/static                the client bundle (files a browser downloads);
//   .next/server (+ standalone) the prerendered pages: a server component that renders process.env.X while `next build` runs
//                               gets the value baked into .next/server/app/*.html and *.rsc, and the server then SERVES those files.
const scanDirs = [
  { label: ".next/static", dir: path.join(root, ".next", "static"), plant: path.join(root, ".next", "static", "chunks", "__canary-selftest.js") },
  { label: ".next/server", dir: path.join(root, ".next", "server"), plant: path.join(root, ".next", "server", "app", "__canary-selftest.html") },
  // `output: "standalone"` copies .next/server again; only look there if it was built (node_modules is skipped: it is not ours).
  ...(existsSync(path.join(root, ".next", "standalone", ".next", "server"))
    ? [{ label: ".next/standalone/.next/server", dir: path.join(root, ".next", "standalone", ".next", "server"), plant: path.join(root, ".next", "standalone", ".next", "server", "app", "__canary-selftest.html") }]
    : []),
];

check("62f: .next/static exists and is not empty", walkFiles(scanDirs[0].dir).length > 0, `${walkFiles(scanDirs[0].dir).length} files`);

for (const { label, dir, plant } of scanDirs) {
  // self-test: the search must find a canary that IS there, in this very directory
  mkdirSync(path.dirname(plant), { recursive: true });
  writeFileSync(plant, `var leaked = "${canary.ENCRYPTION_KEY}";\n`);
  const planted = countHits(dir);
  rmSync(plant, { force: true });
  check(`62f self-test: the search finds a planted canary in ${label}`, planted.hits >= 1, `${planted.hits} hit(s)`);

  const real = countHits(dir);
  check(`62f: no canary value in ${label}${label === ".next/static" ? " (the client bundle)" : " (prerendered pages and server files)"}`, real.hits === 0, `${real.hits} hit(s) in ${real.files} files`);
}
const publicVars = Object.keys(process.env).filter((k) => k.startsWith("NEXT_PUBLIC_"));
check("62f: no NEXT_PUBLIC_ variable is set in this environment", publicVars.length === 0, publicVars.join(",") || "none");

// ---- 77b ------------------------------------------------------------------------------------------------------
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}
function tryConnect(host, port, ms = 2500) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (r) => {
      sock.destroy();
      resolve(r);
    };
    sock.setTimeout(ms, () => done("timeout"));
    sock.on("connect", () => done("open"));
    sock.on("error", (e) => done(e.code || "error"));
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const port = await freePort();
let log = "";
const server = spawn(npm, ["start", "--", "-p", String(port)], {
  cwd: root,
  env: { ...process.env, ...canary, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" },
  shell: process.platform === "win32",
  stdio: ["ignore", "pipe", "pipe"],
});
server.stdout.on("data", (d) => (log += d));
server.stderr.on("data", (d) => (log += d));

try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(500);
    up = (await tryConnect("127.0.0.1", port, 500)) === "open";
  }
  check("77b: `npm start` is up on 127.0.0.1", up, `port ${port}`);
  if (!up) console.log(log.split("\n").slice(-15).join("\n"));

  const external = Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === "IPv4" && !i.internal)
    .map((i) => i.address);
  if (external.length === 0) {
    console.log("NOTE  77b: this machine has no non-loopback IPv4 address; only the startup line is checked");
  }
  for (const ip of external.slice(0, 2)) {
    const r = await tryConnect(ip, port);
    check(`77b: the same port is NOT reachable on this machine's other address`, r === "ECONNREFUSED" || r === "timeout", `result: ${r}`);
  }
  const listening = /(?:Local|Network):\s+https?:\/\/([^:\s]+):\d+/g;
  const hosts = [...log.matchAll(listening)].map((m) => m[1]);
  check("77b: the startup line names 127.0.0.1 and no wildcard address", hosts.length > 0 && hosts.every((h) => h === "127.0.0.1" || h === "localhost"), `hosts in the log: ${hosts.join(",") || "none printed"}`);

  // ---- 63 (live half): the built server really sends the headers ----------------------------------------------
  // The fixed ones (next.config.ts) are compared exactly. The Content-Security-Policy is built per request by src/proxy.ts (a fresh nonce),
  // so it is checked directive by directive further down (S-136 step 4).
  const EVERY = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY" };
  for (const p of ["/", "/api/health", "/connect/x", "/api/oauth/x/callback", "/no-such-page"]) {
    let res;
    try {
      res = await fetch(`http://127.0.0.1:${port}${p}`, { redirect: "manual" });
    } catch (e) {
      check(`63: GET ${p} answers`, false, e.message);
      continue;
    }
    const wrong = Object.entries(EVERY).filter(([k, v]) => res.headers.get(k) !== v).map(([k]) => k);
    if (!(res.headers.get("content-security-policy") ?? "").includes("frame-ancestors 'none'")) wrong.push("content-security-policy(frame-ancestors)");
    check(`63: GET ${p} (HTTP ${res.status}) has the baseline headers`, wrong.length === 0, wrong.length ? `missing or wrong: ${wrong.join(",")}` : "");
    // Next adds its own no-store to dynamic pages and 404s, so only the positive case is meaningful live
    // (that ordinary pages do NOT get our rule is checked in headers.test.ts, on the configuration).
    const wantNoStore = p.startsWith("/connect/") || p === "/api/oauth/x/callback";
    if (wantNoStore) {
      const cc = res.headers.get("cache-control") ?? "";
      check(`63: GET ${p} has Cache-Control: no-store`, cc.includes("no-store"), `cache-control: ${cc || "(none)"}`);
    }
  }

  // ---- S-136 step 2 (live half): the built server refuses cross-site writes -----------------------------------------
  // The unit tests (src/lib/csrf.test.ts) call the rules; this proves the built app actually runs them in front of a route handler
  // and a Server Action call. No database is needed: a refused request never reaches the code, and an allowed one may answer 503.
  const own = `http://127.0.0.1:${port}`;
  const send = async (label, p, headers, expectRefused, reason) => {
    try {
      const res = await fetch(`${own}${p}`, { method: "POST", redirect: "manual", headers });
      const got = res.headers.get("x-spectravo-refused");
      const ok = expectRefused ? res.status === 403 && (!reason || got === reason) : res.status !== 403;
      check(`CSRF: ${label}`, ok, `HTTP ${res.status}${got ? `, refused: ${got}` : ""}`);
    } catch (e) {
      check(`CSRF: ${label}`, false, e.message);
    }
  };
  await send("POST /api/health from another site's Origin is refused (403)", "/api/health", { origin: "https://evil.example" }, true, "origin_mismatch");
  await send("a Server Action call (Next-Action header) from another site's Origin is refused (403)", "/", { origin: "https://evil.example", "next-action": "0".repeat(40), "content-type": "text/plain;charset=UTF-8" }, true, "origin_mismatch");
  await send("the app's own host with the OTHER scheme (an https Origin on this http app) is refused", "/api/health", { origin: own.replace(/^http:/, "https:") }, true, "origin_scheme");
  await send("Origin: null is refused", "/api/health", { origin: "null" }, true, "origin_null");
  await send("Sec-Fetch-Site: cross-site is refused even with our own Origin", "/api/health", { origin: own, "sec-fetch-site": "cross-site" }, true, "cross_site_fetch");
  await send("a cookie and no Origin at all is refused", "/api/health", { cookie: "spectravo_session=fake-value-for-this-check" }, true, "no_origin_with_cookie");
  await send("the app's own Origin is NOT refused", "/api/health", { origin: own }, false);
  await send("curl style (no Origin, no cookie) is NOT refused", "/api/health", {}, false);
  try {
    const res = await fetch(`${own}/`, { redirect: "manual", headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" } });
    check("CSRF: a GET is never refused by the CSRF rule (it changes nothing)", res.status !== 403, `HTTP ${res.status}`);
  } catch (e) {
    check("CSRF: a GET is never refused by the CSRF rule", false, e.message);
  }

  // ---- S-184 item 2 (live): the Host allow-list on the real built server --------------------------------------------------
  // Same idea as the CSRF rows above, with a hand-made Host header (fetch() would not let a script set it; node:http does, like a rebinding
  // page's DNS answer does for a browser). The server was started without APP_BASE_URL: its own port (Next.js writes it to PORT) is the only
  // port 127.0.0.1 / localhost are accepted on.
  const hostReq = (host, extra = {}, method = "GET", p = "/api/health") =>
    new Promise((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port, path: p, method, headers: { host, ...extra } }, (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode, refused: res.headers["x-spectravo-refused"], type: res.headers["content-type"] ?? "", body }));
      });
      r.on("error", reject);
      r.end();
    });
  const hostRow = async (label, host, extra, expectRefused, method = "GET", p = "/api/health") => {
    try {
      const a = await hostReq(host, extra, method, p);
      const isRefused = a.status === 400 && a.refused === "host_not_allowed";
      const echoed = a.body.includes("evil.example");
      check(`Host: ${label}`, isRefused === expectRefused && (!expectRefused || (/^text\/plain/.test(a.type) && !echoed)), `HTTP ${a.status}${a.refused ? `, refused: ${a.refused}` : ""}`);
    } catch (e) {
      check(`Host: ${label}`, false, e.message);
    }
  };
  await hostRow("127.0.0.1 on the server's own port is answered", `127.0.0.1:${port}`, {}, false);
  await hostRow("localhost on the server's own port is answered (an SSH tunnel, docker on your machine)", `localhost:${port}`, {}, false);
  await hostRow("a page is answered on 127.0.0.1", `127.0.0.1:${port}`, {}, false, "GET", "/");
  await hostRow("another name (DNS rebinding) gets the plain 400 page", `evil.example:${port}`, {}, true);
  await hostRow("the same for a page", `evil.example:${port}`, {}, true, "GET", "/");
  await hostRow("the same for a POST with a matching Origin (the Host rule is first)", `evil.example:${port}`, { origin: `http://evil.example:${port}` }, true, "POST");
  await hostRow("a spoofed X-Forwarded-Host is not believed without TRUSTED_PROXY_HOPS", `evil.example:${port}`, { "x-forwarded-host": `localhost:${port}` }, true);
  await hostRow("localhost on another port is refused", `localhost:${port + 1}`, {}, true);
  await hostRow("a trailing dot is refused", `localhost.:${port}`, {}, true);
  await hostRow("user info in front is refused", `evil.example@localhost:${port}`, {}, true);

  // ---- S-185 F1 (live): the host port is not the container's port ---------------------------------------------------------
  // `SPECTRAVO_PORT=3001 docker compose up` maps host 127.0.0.1:3001 to the container's 3000. Here: a second real server on its own port
  // ("inside the container", where Next.js writes PORT), the environment the compose file now gives it (SPECTRAVO_PORT = the host port, and an
  // APP_BASE_URL that still names 3000, as older installs have), and a plain TCP forward from the "host port" to it (that is all `-p` is).
  {
    const inner = await freePort();
    let outer = await freePort();
    while (outer === inner) outer = await freePort();
    let log2 = "";
    const second = spawn(npm, ["start", "--", "-p", String(inner)], {
      cwd: root,
      env: { ...process.env, ...canary, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1", APP_BASE_URL: "http://127.0.0.1:3000", SPECTRAVO_PORT: String(outer) },
      shell: process.platform === "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    second.stdout.on("data", (d) => (log2 += d));
    second.stderr.on("data", (d) => (log2 += d));
    const forward = net.createServer((c) => {
      const u = net.connect(inner, "127.0.0.1");
      c.pipe(u);
      u.pipe(c);
      c.on("error", () => u.destroy());
      u.on("error", () => c.destroy());
    });
    await new Promise((resolve) => forward.listen(outer, "127.0.0.1", resolve));
    const viaForward = (host) =>
      new Promise((resolve, reject) => {
        const r = http.request({ host: "127.0.0.1", port: outer, path: "/api/health", method: "GET", headers: { host } }, (res) => {
          let body = "";
          res.on("data", (d) => (body += d));
          res.on("end", () => resolve({ status: res.statusCode, refused: res.headers["x-spectravo-refused"], body }));
        });
        r.on("error", reject);
        r.end();
      });
    try {
      let up2 = false;
      for (let i = 0; i < 60 && !up2; i++) {
        await sleep(500);
        up2 = (await tryConnect("127.0.0.1", inner, 500)) === "open";
      }
      check("F1: the second server (host port != container port) is up", up2, `container port ${inner}, host port ${outer}`);
      if (!up2) console.log(log2.split("\n").slice(-15).join("\n"));
      for (const host of [`127.0.0.1:${outer}`, `localhost:${outer}`]) {
        try {
          const a = await viaForward(host);
          check(`F1: Host ${host} (the published port, through the forward) is answered, not refused with the 400 page`, a.status !== 400 && a.refused !== "host_not_allowed", `HTTP ${a.status}`);
        } catch (e) {
          check(`F1: Host ${host} is answered`, false, e.message);
        }
      }
      try {
        const a = await viaForward(`evil.example:${outer}`);
        check("F1: the refusal page (another name) names the published port, not 3000", a.status === 400 && a.body.includes(`http://localhost:${outer}`) && !/:3000\b/.test(a.body), `HTTP ${a.status}`);
      } catch (e) {
        check("F1: the refusal page names the published port", false, e.message);
      }
    } finally {
      forward.close();
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(second.pid), "/T", "/F"]);
      else second.kill("SIGTERM");
    }
  }

  // ---- S-270 (live): POST /api/mcp on the real built server (design test 22) ------------------------------------------------------------
  // No database here (DATABASE_URL names a host that does not exist), so everything below is decided BEFORE a token is looked up, or fails with the fixed
  // "cannot reach the database" answer. The 200-with-a-real-token and the call log are src/lib/mcp/route.int.test.ts and protocol.int.test.ts.
  // A token-shaped value for the checks that must never echo it back: built here from pieces, random, not a real token of any database.
  {
    const fakeToken = ["spv", "_", randomBytes(32).toString("base64url")].join("");
    const mcp = (host, headers = {}, body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }), method = "POST") =>
      new Promise((resolve, reject) => {
        const r = http.request({ host: "127.0.0.1", port, path: "/api/mcp", method, headers: { host, "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } }, (res) => {
          let text = "";
          res.on("data", (d) => (text += d));
          res.on("end", () => resolve({ status: res.statusCode, refused: res.headers["x-spectravo-refused"], www: res.headers["www-authenticate"], cache: res.headers["cache-control"], text }));
        });
        r.on("error", reject);
        if (body !== null) r.write(body);
        r.end();
      });
    const mcpRow = async (label, host, headers, want, body, method) => {
      try {
        const a = await mcp(host, headers, body, method);
        const problems = [];
        if (a.status !== want.status) problems.push(`HTTP ${a.status}, wanted ${want.status}`);
        if (want.refused && a.refused !== want.refused) problems.push(`refused: ${a.refused ?? "none"}, wanted ${want.refused}`);
        if (want.www && a.www !== want.www) problems.push(`WWW-Authenticate: ${a.www ?? "none"}`);
        if (a.text.includes(fakeToken) || a.text.includes("evil.example")) problems.push("the answer echoes a request value");
        check(`MCP: ${label}`, problems.length === 0, problems.join("; ") || `HTTP ${a.status}${a.refused ? `, refused: ${a.refused}` : ""}`);
      } catch (e) {
        check(`MCP: ${label}`, false, e.message);
      }
    };
    const own1 = `127.0.0.1:${port}`;
    await mcpRow("another Host (DNS rebinding) gets the plain 400 before anything else, even with a token", `evil.example:${port}`, { authorization: `Bearer ${fakeToken}` }, { status: 400, refused: "host_not_allowed" });
    await mcpRow("no Authorization header answers 401 with `WWW-Authenticate: Bearer` (the route is reached and refuses)", own1, {}, { status: 401, www: "Bearer" });
    await mcpRow("a malformed token answers the same 401", own1, { authorization: "Bearer not-a-token" }, { status: 401, www: "Bearer" });
    // S-289 F1: /api/mcp is OUTSIDE the proxy's matcher (a request that goes through the proxy is buffered whole before the route runs). Every 403 below is the
    // ROUTE's own (its body says "AI clients", and there is no X-Spectravo-Refused header, which only the proxy sets); the route refuses ANY Origin, Cookie or
    // Sec-Fetch-Site header, which is stricter than the proxy's CSRF check was.
    for (const [label, extra] of [
      ["another site's Origin", { origin: "https://evil.example" }],
      ["Sec-Fetch-Site: cross-site", { "sec-fetch-site": "cross-site" }],
      ["a cookie and no Origin", { cookie: "spectravo_session=fake-value-for-this-check" }],
      ["the app's own Origin", { origin: `http://127.0.0.1:${port}` }],
    ]) {
      try {
        const a = await mcp(own1, { ...extra, authorization: `Bearer ${fakeToken}` });
        check(`MCP: ${label} is refused by the route itself (403, no X-Spectravo-Refused: the proxy is not in front of this route)`, a.status === 403 && !a.refused && /AI clients/.test(a.text) && !a.text.includes("evil.example") && !a.text.includes(fakeToken), `HTTP ${a.status}, refused header: ${a.refused ?? "none"}`);
      } catch (e) {
        check(`MCP: ${label} is refused by the route itself`, false, e.message);
      }
    }
    // the exception in src/proxy.ts is EXACT: a longer path is still run through the proxy (its CSRF check answers, with its marker header)
    for (const p2 of ["/api/mcpx", "/api/mcp/x"]) {
      try {
        const res = await fetch(`${own}${p2}`, { method: "POST", headers: { origin: "https://evil.example" }, body: "x" });
        check(`MCP: POST ${p2} (not the route) still goes through the proxy: another site's Origin gets its 403 origin_mismatch`, res.status === 403 && res.headers.get("x-spectravo-refused") === "origin_mismatch", `HTTP ${res.status}, refused: ${res.headers.get("x-spectravo-refused") ?? "none"}`);
      } catch (e) {
        check(`MCP: POST ${p2} still goes through the proxy`, false, e.message);
      }
    }
    // a Next-Action header on a POST to /api/mcp cannot reach a Server Action: the route answers it like any other request without a token (401, its own body)
    try {
      const manifest = JSON.parse(readFileSync(path.join(root, ".next", "server", "server-reference-manifest.json"), "utf8"));
      const actionId = Object.keys(manifest.node ?? {})[0];
      if (!actionId) throw new Error("no Server Action id in the manifest to try");
      const res = await fetch(`${own}/api/mcp`, { method: "POST", headers: { "next-action": actionId, "content-type": "text/plain;charset=UTF-8" }, body: "[]" });
      const text = await res.text();
      check("MCP: a POST to /api/mcp with a real Server Action id in Next-Action is answered by the route (401 Bearer), not by the action", res.status === 401 && res.headers.get("www-authenticate") === "Bearer" && /"jsonrpc":"2.0"/.test(text), `HTTP ${res.status}`);
    } catch (e) {
      check("MCP: a POST to /api/mcp with a real Server Action id in Next-Action is answered by the route", false, e.message);
    }
    await mcpRow("a Content-Length over 256 KB is 413 without a database (the token is only shaped right, and the database is not there)", own1, { authorization: `Bearer ${fakeToken}`, "content-length": String(300_000) }, { status: 413 }, "x".repeat(300_000));
    await mcpRow("a well-shaped token with no database behind it gets a fixed refusal, never a stack or the token", own1, { authorization: `Bearer ${fakeToken}` }, { status: 503 });
    await mcpRow("GET /api/mcp is 405 (no stream, no session)", own1, { authorization: `Bearer ${fakeToken}` }, { status: 405 }, null, "GET");
    await mcpRow("DELETE /api/mcp is 405", own1, { authorization: `Bearer ${fakeToken}` }, { status: 405 }, null, "DELETE");
    // S-289 L3: the route has no OPTIONS handler, but Next.js answers OPTIONS itself: 204, an Allow header that names only OPTIONS and POST, and no CORS header.
    // The route is not called, so no token is asked for and nothing is looked up; the answer carries no information and lets no browser page call the route.
    try {
      const res = await fetch(`${own}/api/mcp`, { method: "OPTIONS" });
      const allow = (res.headers.get("allow") ?? "").split(",").map((x) => x.trim()).sort().join(",");
      const cors = [...res.headers.keys()].filter((k) => k.startsWith("access-control-"));
      check("MCP: OPTIONS /api/mcp is Next's own 204 with `Allow: OPTIONS, POST` and no CORS header (no token needed, the route is not called)", res.status === 204 && allow === "OPTIONS,POST" && cors.length === 0, `HTTP ${res.status}, Allow: ${res.headers.get("allow") ?? "none"}, CORS headers: ${cors.join(",") || "none"}`);
    } catch (e) {
      check("MCP: OPTIONS /api/mcp is Next's own 204", false, e.message);
    }
    // S-289 F1 (Skeptic S-271): the answer must come BEFORE the body has arrived. A slow body (24 x 64 KB, one piece every 100 ms, about 2.4 s in all)
    // is sent on a real socket; the check is how much of it the client had sent when the first byte of the answer came back. When a request that has a
    // body goes through src/proxy.ts, Next.js buffers the whole body for the proxy and waits for its end before any route runs, so the answer then comes
    // at the END of the body (all 24 pieces sent). /api/mcp is outside the proxy's matcher, so the route decides from the headers alone.
    const slow = (host, headers, { pieces = 24, pieceBytes = 65_536, everyMs = 100, contentLength = null } = {}) =>
      new Promise((resolve, reject) => {
        const t0 = Date.now();
        let sent = 0;
        let answered = null;
        const h = { host, "content-type": "application/json", accept: "application/json, text/event-stream", ...headers };
        if (contentLength !== null) h["content-length"] = String(contentLength);
        else h["transfer-encoding"] = "chunked";
        const r = http.request({ host: "127.0.0.1", port, path: "/api/mcp", method: "POST", headers: h }, (res) => {
          answered = { status: res.statusCode, ms: Date.now() - t0, sent };
          res.resume();
          res.on("end", () => {
            clearInterval(timer);
            r.destroy();
            resolve(answered);
          });
        });
        r.on("error", (e) => {
          clearInterval(timer);
          if (answered) resolve(answered);
          else reject(e);
        });
        const piece = Buffer.alloc(pieceBytes, 120);
        const timer = setInterval(() => {
          if (sent >= pieces) {
            clearInterval(timer);
            r.end();
            return;
          }
          sent++;
          r.write(piece);
        }, everyMs);
      });
    const slowRow = async (label, host, headers, wantStatus, opts) => {
      try {
        const a = await slow(host, headers, opts);
        const pieces = opts?.pieces ?? 24;
        const problems = [];
        if (a.status !== wantStatus) problems.push(`HTTP ${a.status}, wanted ${wantStatus}`);
        // answered with at most a quarter of the body sent: the answer did not wait for the body
        if (a.sent > pieces / 4) problems.push(`the answer came after ${a.sent} of ${pieces} pieces had been sent (${a.ms} ms): the server waited for the body`);
        check(`MCP slow body: ${label}`, problems.length === 0, problems.join("; ") || `HTTP ${a.status} after ${a.sent} of ${pieces} pieces, ${a.ms} ms`);
      } catch (e) {
        check(`MCP slow body: ${label}`, false, e.message);
      }
    };
    await slowRow("no Authorization: 401 before the body arrives", own1, {}, 401);
    await slowRow("a malformed token: 401 before the body arrives", own1, { authorization: "Bearer not-a-token" }, 401);
    await slowRow("another Host (DNS rebinding): the plain 400 before the body arrives", `evil.example:${port}`, { authorization: `Bearer ${fakeToken}` }, 400);
    await slowRow("the app's own Origin: the route's 403 before the body arrives", own1, { origin: `http://127.0.0.1:${port}`, authorization: `Bearer ${fakeToken}` }, 403);
    await slowRow("a Content-Length over 256 KB: 413 before the body arrives (300 KB announced, trickled over one second)", own1, { authorization: `Bearer ${fakeToken}` }, 413, { contentLength: 300_000, pieces: 10, pieceBytes: 30_000 });
    try {
      const a = await mcp(own1, { authorization: `Bearer ${fakeToken}` });
      check("MCP: the answers are not cacheable", /no-store/.test(a.cache ?? ""), `cache-control: ${a.cache ?? "none"}`);
    } catch (e) {
      check("MCP: the answers are not cacheable", false, e.message);
    }
  }

  // ---- S-136 step 4 (live): the real built app's Content-Security-Policy and HSTS, read off the wire ---------------------
  const dirsOf = (csp) =>
    Object.fromEntries(
      csp
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const [k, ...v] = s.split(/\s+/);
          return [k, v];
        }),
    );
  const nonceOf = (tokens = []) => tokens.filter((t) => /^'nonce-[A-Za-z0-9+/=]{16,}'$/.test(t)).map((t) => t.slice(7, -1));
  for (const p of ["/", "/api/health", "/connect/x", "/no-such-page"]) {
    let res;
    try {
      res = await fetch(`${own}${p}`, { redirect: "manual" });
    } catch (e) {
      check(`CSP: GET ${p} answers`, false, e.message);
      continue;
    }
    const csp = res.headers.get("content-security-policy") ?? "";
    const d = dirsOf(csp);
    const script = d["script-src"] ?? [];
    const style = d["style-src"] ?? [];
    const problems = [];
    if (csp.split("default-src").length !== 2) problems.push("not exactly one policy");
    if (JSON.stringify(d["default-src"]) !== JSON.stringify(["'self'"])) problems.push("default-src is not 'self'");
    if (nonceOf(script).length !== 1) problems.push("script-src needs exactly one nonce");
    if (!script.includes("'strict-dynamic'")) problems.push("script-src lacks 'strict-dynamic'");
    for (const bad of ["'unsafe-inline'", "'unsafe-eval'", "*", "http:", "https:", "data:"]) if (script.includes(bad)) problems.push(`script-src has ${bad}`);
    if (style.includes("'unsafe-inline'")) problems.push("style-src has 'unsafe-inline' (only style-src-attr may)");
    if (JSON.stringify(d["object-src"]) !== JSON.stringify(["'none'"])) problems.push("object-src is not 'none'");
    if (JSON.stringify(d["base-uri"]) !== JSON.stringify(["'self'"])) problems.push("base-uri is not 'self'");
    if (JSON.stringify(d["form-action"]) !== JSON.stringify(["'self'"])) problems.push("form-action is not 'self'");
    if (JSON.stringify(d["frame-ancestors"]) !== JSON.stringify(["'none'"])) problems.push("frame-ancestors is not 'none'");
    if ("upgrade-insecure-requests" in d) problems.push("upgrade-insecure-requests over plain http");
    if (res.headers.get("strict-transport-security")) problems.push("HSTS sent over plain http");
    if (!(res.headers.get("permissions-policy") ?? "").includes("camera=()")) problems.push("no Permissions-Policy");
    check(`CSP: GET ${p} (HTTP ${res.status}) sends a strict policy and no HSTS over http`, problems.length === 0, problems.join("; "));
  }
  {
    const a = await fetch(`${own}/no-such-page`);
    const b = await fetch(`${own}/no-such-page`);
    const na = nonceOf(dirsOf(a.headers.get("content-security-policy") ?? "")["script-src"]);
    const nb = nonceOf(dirsOf(b.headers.get("content-security-policy") ?? "")["script-src"]);
    check("CSP: a new nonce for every request", na.length === 1 && nb.length === 1 && na[0] !== nb[0]);
    const html = await a.text();
    const scripts = html.match(/<script\b[^>]*>/g) ?? [];
    const withNonce = scripts.filter((s) => s.includes(`nonce="${na[0]}"`));
    check("CSP: every <script> tag in the page carries this request's nonce", scripts.length > 0 && withNonce.length === scripts.length, `${withNonce.length} of ${scripts.length}`);
  }
  {
    const res = await fetch(`${own}/api/health`, { headers: { "x-forwarded-proto": "https" } });
    check("HSTS: sent when the request came in over https (max-age=15552000, no includeSubDomains, no preload)", res.headers.get("strict-transport-security") === "max-age=15552000", `${res.headers.get("strict-transport-security")}`);
    check("CSP: upgrade-insecure-requests only over https", "upgrade-insecure-requests" in dirsOf(res.headers.get("content-security-policy") ?? ""));
    const refused = await fetch(`${own}/api/health`, { method: "POST", headers: { origin: "https://evil.example", "x-forwarded-proto": "https" } });
    check("CSP + HSTS also on a refused (403) answer", refused.status === 403 && !!refused.headers.get("content-security-policy") && !!refused.headers.get("strict-transport-security"), `HTTP ${refused.status}`);
  }

  if (process.platform === "linux") {
    const ss = spawnSync("ss", ["-ltn", `sport = :${port}`], { encoding: "utf8" });
    if (ss.status === 0) {
      // Only the LOCAL address column counts: the peer column of a listening socket is always 0.0.0.0:* on Linux (S-092 R1).
      const locals = localListenAddresses(ss.stdout).filter((a) => a.endsWith(`:${port}`));
      check("77b: `ss -ltn` shows 127.0.0.1 only", locals.length > 0 && listensOnLoopbackOnly(ss.stdout), locals.join(" ") || "no LISTEN line for this port");
    } else {
      // A missing `ss` must not pass silently on Linux (the CI runner has it).
      check("77b: `ss -ltn` could be run", false, `exit ${ss.status}${ss.error ? `: ${ss.error.message}` : ""}`);
    }
  }
} finally {
  // `npm start` runs next in a child process: stop the whole tree.
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"]);
  else server.kill("SIGTERM");
}

console.log(failures === 0 ? "\nall built-app checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
