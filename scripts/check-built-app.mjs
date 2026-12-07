// Checks that need the REAL built app (tests 62f, 77b and the live half of 63):
//
//   62f  Build with canary values for ENCRYPTION_KEY, DATABASE_URL and a fake client secret in the environment, then look for
//        them inside .next/static (the files a browser can download): 0 hits. A self-test first proves the search works.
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
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
const staticDir = path.join(root, ".next", "static");
check("62f: .next/static exists and is not empty", walkFiles(staticDir).length > 0, `${walkFiles(staticDir).length} files`);

// self-test: the search must find a canary that IS there
const selfTestFile = path.join(staticDir, "chunks", "__canary-selftest.js");
mkdirSync(path.dirname(selfTestFile), { recursive: true });
writeFileSync(selfTestFile, `var leaked = "${canary.ENCRYPTION_KEY}";\n`);
const planted = countHits(staticDir);
rmSync(selfTestFile, { force: true });
check("62f self-test: the search finds a planted canary", planted.hits >= 1, `${planted.hits} hit(s)`);

const real = countHits(staticDir);
check("62f: no canary value in the client bundle (.next/static)", real.hits === 0, `${real.hits} hit(s) in ${real.files} files`);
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
  const EVERY = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "x-frame-options": "DENY", "content-security-policy": "frame-ancestors 'none'" };
  for (const p of ["/", "/api/health", "/connect/x", "/api/oauth/x/callback", "/no-such-page"]) {
    let res;
    try {
      res = await fetch(`http://127.0.0.1:${port}${p}`, { redirect: "manual" });
    } catch (e) {
      check(`63: GET ${p} answers`, false, e.message);
      continue;
    }
    const wrong = Object.entries(EVERY).filter(([k, v]) => res.headers.get(k) !== v).map(([k]) => k);
    check(`63: GET ${p} (HTTP ${res.status}) has the four baseline headers`, wrong.length === 0, wrong.length ? `missing or wrong: ${wrong.join(",")}` : "");
    // Next adds its own no-store to dynamic pages and 404s, so only the positive case is meaningful live
    // (that ordinary pages do NOT get our rule is checked in headers.test.ts, on the configuration).
    const wantNoStore = p.startsWith("/connect/") || p === "/api/oauth/x/callback";
    if (wantNoStore) {
      const cc = res.headers.get("cache-control") ?? "";
      check(`63: GET ${p} has Cache-Control: no-store`, cc.includes("no-store"), `cache-control: ${cc || "(none)"}`);
    }
  }

  if (process.platform === "linux") {
    const ss = spawnSync("ss", ["-ltn", `sport = :${port}`], { encoding: "utf8" });
    if (ss.status === 0) {
      const lines = ss.stdout.split("\n").filter((l) => l.includes(`:${port}`));
      check("77b: `ss -ltn` shows 127.0.0.1 only", lines.length > 0 && lines.every((l) => /127\.0\.0\.1:/.test(l) && !/(0\.0\.0\.0|\*|\[::\]):/.test(l)), lines.map((l) => l.trim().split(/\s+/).slice(3, 4).join()).join(" "));
    }
  }
} finally {
  // `npm start` runs next in a child process: stop the whole tree.
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"]);
  else server.kill("SIGTERM");
}

console.log(failures === 0 ? "\nall built-app checks passed" : `\n${failures} check(s) failed`);
process.exit(failures === 0 ? 0 : 1);
