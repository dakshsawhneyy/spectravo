// Test 60 (design 16a): the paid-mode folder cannot reach a self-host build. Runs the REAL build paths, not a staged copy:
//   1. puts a dummy src/hosted/x.ts holding a marker into the checkout (as it would be in every clone once M11 adds the folder),
//   2. runs `npm run build` and `npm run build:worker`, and greps .next and dist for the marker (expected: 0 hits),
//   3. optionally (--docker) runs the real `docker compose build` and greps the image's /app for the marker.
// The dummy file is always removed again, and a leftover one is refused at the start (so the script never deletes real M11 code).
// Usage: node scripts/check-hosted-gate.mjs [--docker]
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "src", "hosted");
const file = path.join(dir, "x.ts");
// the marker is built at run time so that this script does not contain it as one string
const MARKER = ["SPECTRAVO", "HOSTED", "ONLY"].join("_");
const withDocker = process.argv.includes("--docker");
// --canary: prove the grep can see the marker: temporarily import the dummy file from the website and the worker, and EXPECT hits.
const canary = process.argv.includes("--canary");
const touched = [path.join(root, "src", "instrumentation.ts"), path.join(root, "src", "worker", "index.ts")];
const originals = new Map();

if (existsSync(dir)) {
  console.error("src/hosted already exists: not touching it. Run this where the folder is absent (the build in M5 has none).");
  process.exit(2);
}

function walk(d, hits) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, hits);
    else if (e.isFile() && statSync(p).size < 50_000_000 && readFileSync(p).includes(MARKER)) hits.push(path.relative(root, p));
  }
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const run = (args) => {
  const r = spawnSync(npm, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) throw new Error(`npm ${args.join(" ")} failed (exit ${r.status})`);
};

let failed = false;
try {
  mkdirSync(dir);
  writeFileSync(file, `// dummy file for the hosted-gate test\nexport const secret = "${MARKER}";\nexport default function hostedOnly() { return "${MARKER}"; }\n`);
  if (canary) {
    for (const t of touched) {
      originals.set(t, readFileSync(t, "utf8"));
      writeFileSync(t, ['import { secret as hostedCanary } from "@/hosted/x";', "console.log(hostedCanary);", originals.get(t)].join("\n"));
    }
  }
  rmSync(path.join(root, ".next"), { recursive: true, force: true });
  rmSync(path.join(root, "dist"), { recursive: true, force: true });
  run(["run", "build"]);
  run(["run", "build:worker"]);
  const hits = [];
  for (const d of [".next", "dist"]) if (existsSync(path.join(root, d))) walk(path.join(root, d), hits);
  console.log(`marker hits in .next and dist: ${hits.length}${hits.length ? `\n  ${hits.join("\n  ")}` : ""}`);
  if (canary ? hits.length === 0 : hits.length > 0) failed = true;
  if (!existsSync(path.join(root, ".next")) || !existsSync(path.join(root, "dist", "worker.mjs"))) {
    console.log("the build output is missing: the check proved nothing");
    failed = true;
  }
  if (withDocker) {
    const wsl = process.platform === "win32";
    const toWsl = (p) => p.replace(/^([A-Za-z]):[\\/]/, (_, l) => `/mnt/${l.toLowerCase()}/`).replace(/\\/g, "/");
    const sh = (cmd) => (wsl ? execFileSync("wsl", ["-e", "bash", "-lc", cmd], { encoding: "utf8" }) : execFileSync("bash", ["-lc", cmd], { encoding: "utf8" }));
    const cwd = wsl ? toWsl(root) : root;
    const tag = "spectravo-hosted-gate-check";
    let built = true;
    try {
      sh(`cd '${cwd}' && docker build -t ${tag} .`);
    } catch {
      built = false;
    }
    if (!built) {
      // With --canary the website imports the dummy file. The image build must then FAIL ("module not found"): the folder is not in the
      // build context at all (.dockerignore), so nothing in the image can ever reach it. Without --canary a failed build is a real failure.
      console.log(canary ? "the image build failed because src/hosted is not in the build context (expected with --canary)" : "the image build failed");
      if (!canary) failed = true;
    } else {
      const n = sh(`docker run --rm --entrypoint sh ${tag} -c "grep -rl ${MARKER} /app 2>/dev/null | wc -l"`).trim();
      sh(`docker image rm -f ${tag}`);
      console.log(`marker hits in the image: ${n}`);
      if (canary ? n === "0" : n !== "0") failed = true;
    }
  }
} finally {
  for (const [t, text] of originals) writeFileSync(t, text);
  rmSync(dir, { recursive: true, force: true });
}
console.log(
  canary
    ? failed ? "CANARY FAIL: the marker was imported on purpose and the grep did not see it" : "CANARY OK: the grep sees the marker when the file is reachable"
    : failed ? "FAIL: hosted code reached the self-host build" : "OK: no trace of the dummy hosted file in the real build output",
);
process.exit(failed ? 1 : 0);
