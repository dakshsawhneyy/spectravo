// Workflow lint (test 62g): a pull request, a fork or a moved tag must not be able to reach anything.
// Pure functions: they take the workflow text and return a list of plain-words problems (empty = fine).
import yaml from "js-yaml";

type Json = Record<string, unknown>;

const SHA40 = /^[0-9a-f]{40}$/;

function asObject(value: unknown): Json {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

/** Triggers as an object whatever shape the YAML used (`on: push`, `on: [push, pull_request]`, `on: {push: ...}`). */
export function triggersOf(workflow: Json): Json {
  const on = workflow.on ?? workflow.true; // YAML 1.1 parsers turn `on` into the boolean true
  if (typeof on === "string") return { [on]: null };
  if (Array.isArray(on)) return Object.fromEntries(on.map((t) => [String(t), null]));
  return asObject(on);
}

/** Every `uses:` value in the workflow (step level and reusable-workflow level). */
export function usesOf(workflow: Json): string[] {
  const out: string[] = [];
  for (const job of Object.values(asObject(workflow.jobs))) {
    const j = asObject(job);
    if (typeof j.uses === "string") out.push(j.uses);
    const steps = Array.isArray(j.steps) ? j.steps : [];
    for (const step of steps) {
      const s = asObject(step);
      if (typeof s.uses === "string") out.push(s.uses);
    }
  }
  return out;
}

function isPinned(uses: string): boolean {
  if (uses.startsWith("./")) return true; // a file in this repository
  if (uses.startsWith("docker://")) return /@sha256:[0-9a-f]{64}$/.test(uses);
  const at = uses.lastIndexOf("@");
  return at > 0 && SHA40.test(uses.slice(at + 1));
}

const UNTRUSTED_CONTEXT =
  /\$\{\{\s*(?:github\.head_ref|github\.event\.(?:issue|pull_request|comment|review|review_comment|head_commit|commits|pages|workflow_run\.head_branch))[^}]*\}\}/;

/** Rules that hold for EVERY workflow in the repository. */
export function lintWorkflow(name: string, text: string): string[] {
  const problems: string[] = [];
  const add = (msg: string) => problems.push(`${name}: ${msg}`);

  let parsed: unknown;
  try {
    parsed = yaml.load(text);
  } catch (e) {
    return [`${name}: does not parse as YAML (${(e as Error).message.split("\n")[0]})`];
  }
  const wf = asObject(parsed);
  const triggers = triggersOf(wf);

  if ("pull_request_target" in triggers) add("uses pull_request_target (it runs fork code with secrets and a write token)");

  if ("pull_request" in triggers && /\$\{\{\s*secrets[.[]/.test(text)) {
    add("is a pull-request workflow and refers to secrets.* (a fork's pull request must not be able to read anything)");
  }

  for (const uses of usesOf(wf)) {
    if (!isPinned(uses)) add(`"uses: ${uses}" is not pinned to a 40-character commit SHA (a tag can be moved by someone else)`);
  }

  const perms = wf.permissions;
  if (perms === undefined) add("has no top-level `permissions:` (the default token may be able to write)");
  else if (/\bwrite\b/.test(JSON.stringify(perms))) add("asks for a write permission");
  for (const [jobName, job] of Object.entries(asObject(wf.jobs))) {
    const jp = asObject(job).permissions;
    if (jp !== undefined && /\bwrite\b/.test(JSON.stringify(jp))) add(`job "${jobName}" asks for a write permission`);
  }

  for (const [jobName, job] of Object.entries(asObject(wf.jobs))) {
    const steps = Array.isArray(asObject(job).steps) ? (asObject(job).steps as unknown[]) : [];
    for (const step of steps) {
      const s = asObject(step);
      // S-092 N1: the checkout token must not stay in .git/config where project code (npm run build, tests) can read it.
      if (typeof s.uses === "string" && s.uses.startsWith("actions/checkout@") && asObject(s.with)["persist-credentials"] !== false) {
        add(`job "${jobName}" checks out without \`persist-credentials: false\` (the token would stay in .git/config for the rest of the job)`);
      }
      const run = s.run;
      if (typeof run === "string" && UNTRUSTED_CONTEXT.test(run)) {
        add(`job "${jobName}" puts untrusted text (branch name, title, message) straight into a shell command`);
      }
    }
  }
  return problems;
}

/** The extra rules for the secret-scan workflow (62a): every branch, full history, canary, weekly. */
export function lintSecretScanWorkflow(name: string, text: string): string[] {
  const problems: string[] = [];
  const add = (msg: string) => problems.push(`${name}: ${msg}`);
  const wf = asObject(yaml.load(text));
  const triggers = triggersOf(wf);

  if (!("push" in triggers)) add("does not run on push");
  const push = asObject(triggers.push);
  for (const filter of ["branches", "branches-ignore", "tags", "tags-ignore", "paths", "paths-ignore"]) {
    if (filter in push) add(`the push trigger has a "${filter}" filter: it must run on every push to every branch`);
  }
  if (!("pull_request" in triggers)) add("does not run on pull requests");
  const schedule = triggers.schedule;
  if (!Array.isArray(schedule) || schedule.length === 0) add("has no weekly schedule");

  const allSteps = Object.values(asObject(wf.jobs)).flatMap((j) => (Array.isArray(asObject(j).steps) ? (asObject(j).steps as unknown[]) : []));
  const checkout = allSteps.map(asObject).find((s) => typeof s.uses === "string" && s.uses.startsWith("actions/checkout@"));
  if (!checkout) add("does not check out the repository");
  else if (String(asObject(checkout.with)["fetch-depth"]) !== "0") add("the checkout is not `fetch-depth: 0` (a shallow checkout misses removed secrets)");

  const runs = allSteps.map((s) => asObject(s).run).filter((r): r is string => typeof r === "string");
  if (!runs.some((r) => r.includes("secret-scan-canary.mjs"))) add("has no canary self-test step");
  const codeLines = runs.flatMap((r) => r.split("\n")).filter((l) => !l.trim().startsWith("#"));
  if (!codeLines.some((l) => /GITLEAKS_BIN"? +git /.test(l) && l.includes("--ignore-gitleaks-allow"))) {
    add("the scan command does not pass --ignore-gitleaks-allow (an inline comment could switch the scan off)");
  }
  // S-092 R2: git log shows no diff for merge commits unless asked, so the scan must pass -m (and keep --all --full-history).
  const scanLine = codeLines.find((l) => /GITLEAKS_BIN"? +git /.test(l)) ?? "";
  const logOpts = /--log-opts[= ]"([^"]*)"/.exec(scanLine)?.[1] ?? "";
  for (const opt of ["--all", "--full-history", "-m"]) {
    if (!logOpts.split(/\s+/).includes(opt)) add(`the scan command has no ${opt} in --log-opts (merge commits would not be scanned, or not every branch)`);
  }
  if (!runs.some((r) => r.includes("scan-lockfile.mjs"))) add("has no lockfile scan step (gitleaks skips package-lock.json by name, scripts/scan-lockfile.mjs does not)");
  if (!runs.some((r) => /GITLEAKS_SHA256/.test(r) && /sha256sum -c/.test(r))) add("the scanner download is not checksum-verified");
  return problems;
}
