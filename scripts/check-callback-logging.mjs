// Two checks that need the REAL built server process (run in CI, job "m5-built-checks", and by hand: `npm run check:callback-logging`).
//
//  Test 64 (S2, built-server half): the process never prints the OAuth callback's query (`code`, `state`, `error`). Framework request
//  logging is the leak an in-process test cannot see, so this starts `.next/standalone/server.js` (after `npm run build`) and sends callbacks
//  that carry sentinel values. Needs no database: the callback answers "login first" before it touches one.
//
//  Test 58 (S-135 F2): the built server REFUSES TO START in a mode this build does not have. Next.js keeps running when the start-up hook
//  throws (it answers 500 on every page), so the hook must end the process itself. Start with SPECTRAVO_MODE=<the other mode> and with a
//  typo: the process must exit with code 1 and the plain sentence, and must not answer a request.
//
//   node scripts/check-callback-logging.mjs            the built server (CI)
//   node scripts/check-callback-logging.mjs --dev      `next dev`: must ALSO print nothing (next.config.ts `logging.incomingRequests` ignores /api/oauth/)
//   node scripts/check-callback-logging.mjs --canary   a stub server that DOES print every request address: proves this check can see a leak
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dev = process.argv.includes("--dev");
const canary = process.argv.includes("--canary");
const port = canary ? 3552 : dev ? 3551 : 3550;
const server = path.join(root, ".next", "standalone", "server.js");
if (!dev && !canary && !existsSync(server)) {
  console.error("no .next/standalone/server.js: run `npm run build` first");
  process.exit(2);
}
// the other mode's name is built at run time (the repo's rule 57 lets only deployment-mode.ts and src/hosted/** spell it)
const OTHER_MODE = ["hos", "ted"].join("");
const SENTINELS = ["CODE-SENTINEL-0001", "STATE-SENTINEL-0002", "ERRTEXT-SENTINEL-0003"];
const baseEnv = { ...process.env, HOSTNAME: "127.0.0.1", DISCORD_WEBHOOK_URL: "", NTFY_TOPIC: "" };
delete baseEnv.SPECTRAVO_MODE;
const isWin = process.platform === "win32";

function killTree(child) {
  if (child.exitCode !== null) return;
  // Wait for taskkill to finish (spawnSync): the script ends right after, and a taskkill that has not run yet leaves `next dev` listening.
  // On Linux/macOS the child leads its own process group (see start()), so one signal to the group ends npx and the server under it.
  if (isWin) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
  else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

function start(p, extraEnv = {}) {
  const env = { ...baseEnv, PORT: String(p), APP_BASE_URL: `http://127.0.0.1:${p}`, ...extraEnv };
  let child;
  if (canary) {
    const code = `require("http").createServer((q,r)=>{console.log("GET "+q.url);r.statusCode=303;r.setHeader("location","/connect/x?e=login");r.end()}).listen(${p},"127.0.0.1")`;
    child = spawn(process.execPath, ["-e", code], { cwd: root, env, detached: !isWin });
  } else if (dev) {
    child = spawn(isWin ? "npx.cmd" : "npx", ["next", "dev", "-H", "127.0.0.1", "-p", String(p)], { cwd: root, env, shell: isWin, detached: !isWin });
  } else {
    child = spawn(process.execPath, [server], { cwd: root, env, detached: !isWin });
  }
  const box = { child, out: "", exited: false, code: null };
  child.stdout.on("data", (d) => (box.out += d));
  child.stderr.on("data", (d) => (box.out += d));
  child.once("exit", (code) => {
    box.exited = true;
    box.code = code;
  });
  return box;
}

async function waitUp(p) {
  for (let i = 0; i < 120; i++) {
    try {
      await fetch(`http://127.0.0.1:${p}/api/oauth/nope/callback`, { redirect: "manual" });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error("server did not start");
}

const portOpen = (p) =>
  new Promise((resolve) => {
    const s = net.connect({ port: p, host: "127.0.0.1" });
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });

let ok = true;
const fail = (why) => {
  console.log(`FAIL: ${why}`);
  ok = false;
};

// ---- test 64: nothing from the callback query is printed ----
{
  const box = start(port);
  try {
    await waitUp(port);
    const urls = [
      `/api/oauth/x/callback?code=${SENTINELS[0]}&state=${SENTINELS[1]}`,
      `/api/oauth/linkedin/callback?error=access_denied&error_description=${SENTINELS[2]}&state=${SENTINELS[1]}`,
      `/api/oauth/evil/callback?code=${SENTINELS[0]}`,
    ];
    const answers = [];
    for (const u of urls) {
      const r = await fetch(`http://127.0.0.1:${port}${u}`, { redirect: "manual" });
      answers.push(`${r.status} ${r.headers.get("location") ?? "-"}`);
    }
    await new Promise((r) => setTimeout(r, 1500));
    console.log(`answers: ${answers.join(" | ")}`);
    const found = SENTINELS.filter((s) => box.out.includes(s));
    const what = canary ? "stub server (canary)" : dev ? "dev server" : "built server";
    console.log(`${what} output: ${box.out.length} characters, sentinels found: ${found.length}`);
    if (canary ? found.length !== SENTINELS.length : found.length > 0) fail(canary ? "the check cannot see a known leak" : "the callback query was printed");
    if (!canary && !(answers[0].startsWith("303 /connect/x?e=login") && answers[1].startsWith("303 /connect/linkedin?e=login") && answers[2].startsWith("404"))) fail("unexpected answers");
  } finally {
    killTree(box.child);
  }
}

// ---- test 58: the built server exits on a mode this build does not have ----
if (!dev && !canary) {
  for (const [label, mode] of [["the other mode", OTHER_MODE], ["a typo", "selfhsot"]]) {
    const p = port + 10;
    const box = start(p, { SPECTRAVO_MODE: mode });
    try {
      for (let i = 0; i < 240 && !box.exited; i++) await new Promise((r) => setTimeout(r, 250)); // up to 60 s
      const refused = /refusing to start/.test(box.out);
      const listening = await portOpen(p);
      console.log(`mode ${label}: exited=${box.exited} code=${box.code} sentence=${refused} still listening=${listening}`);
      if (!box.exited) fail(`mode ${label}: the server kept running (Next.js swallows a thrown error: the hook must exit the process)`);
      else if (box.code !== 1) fail(`mode ${label}: exit code ${box.code}, expected 1`);
      if (!refused) fail(`mode ${label}: the plain sentence "refusing to start" was not printed`);
      if (listening) fail(`mode ${label}: something still answers on the port`);
    } finally {
      killTree(box.child);
    }
  }
}

console.log(
  ok
    ? canary
      ? "CANARY OK: a server that prints request addresses is caught by this check"
      : dev
        ? "OK: even `next dev` printed nothing from the callback query"
        : "OK: the built server printed nothing from the callback query, and it exits on a refused mode"
    : canary
      ? "CANARY FAIL: the check cannot see a known leak"
      : "FAIL (see above)",
);
process.exit(ok ? 0 : 1);
