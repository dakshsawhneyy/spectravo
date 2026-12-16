// Test 64 (S2, built-server half): the REAL built server process never prints the OAuth callback's query (`code`, `state`, `error`).
// Framework request logging is the leak an in-process test cannot see, so this starts `.next/standalone/server.js` (after `npm run build`)
// and sends callbacks that carry sentinel values. Needs no database: the callback answers "login first" before it touches one.
//   node scripts/check-callback-logging.mjs [--dev]     (--dev = the canary: `next dev` DOES log the query, so the sentinels must be found)
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dev = process.argv.includes("--dev");
const port = dev ? 3551 : 3550;
const server = path.join(root, ".next", "standalone", "server.js");
if (!dev && !existsSync(server)) {
  console.error("no .next/standalone/server.js: run `npm run build` first");
  process.exit(2);
}
const SENTINELS = ["CODE-SENTINEL-0001", "STATE-SENTINEL-0002", "ERRTEXT-SENTINEL-0003"];
const env = { ...process.env, PORT: String(port), HOSTNAME: "127.0.0.1", APP_BASE_URL: `http://127.0.0.1:${port}`, DISCORD_WEBHOOK_URL: "", NTFY_TOPIC: "" };
const child = dev
  ? spawn(process.platform === "win32" ? "npx.cmd" : "npx", ["next", "dev", "-H", "127.0.0.1", "-p", String(port)], { cwd: root, env, shell: process.platform === "win32" })
  : spawn(process.execPath, [server], { cwd: root, env });
let out = "";
child.stdout.on("data", (d) => (out += d));
child.stderr.on("data", (d) => (out += d));

async function waitUp() {
  for (let i = 0; i < 120; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/api/oauth/nope/callback`, { redirect: "manual" });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error("server did not start");
}

let ok = true;
try {
  await waitUp();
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
  const found = SENTINELS.filter((s) => out.includes(s));
  console.log(`${dev ? "dev server" : "built server"} output: ${out.length} characters, sentinels found: ${found.length}`);
  if (dev ? found.length === 0 : found.length > 0) ok = false;
  if (!dev && !(answers[0].startsWith("303 /connect/x?e=login") && answers[1].startsWith("303 /connect/linkedin?e=login") && answers[2].startsWith("404"))) {
    console.log("unexpected answers");
    ok = false;
  }
} finally {
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"]);
  else child.kill("SIGKILL");
}
console.log(ok ? (dev ? "CANARY OK: the dev server logs the query, and this check can see it" : "OK: the built server printed nothing from the callback query") : dev ? "CANARY FAIL: the check cannot see a known leak" : "FAIL: the callback query was printed");
process.exit(ok ? 0 : 1);
