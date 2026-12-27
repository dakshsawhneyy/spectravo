// Workflow lint (test 62g): a pull request, a fork or a moved tag must not be able to reach anything.
// Pure functions: they take the workflow text and return a list of plain-words problems (empty = fine).
import yaml from "js-yaml";

type Json = Record<string, unknown>;

const SHA40 = /^[0-9a-f]{40}$/;

function asObject(value: unknown): Json {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

/** S-275 L4: which files in `.github/workflows/` the repository lints. Case-insensitive, so a `x.YML` is never skipped (failing closed costs nothing). */
export function isWorkflowFileName(file: string): boolean {
  return /\.ya?ml$/i.test(file);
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

/**
 * S-274 D-A (Daksh 23 Dec 2026, option a): the single place in the repository where a write permission is allowed.
 * File `.github/workflows/pages.yml` (matched by the full repo-relative path the caller passes, never by a bare or partial name),
 * job `deploy` (exact name), permissions exactly `pages: write` + `id-token: write` (what actions/deploy-pages needs to publish).
 * Nothing else is excused: not another job, not another file, not the workflow level, not `write-all`, not one more permission.
 */
export const PAGES_WORKFLOW_PATH = ".github/workflows/pages.yml";
export const PAGES_DEPLOY_JOB = "deploy";
const DEPLOY_JOB_KEYS = ["needs", "runs-on", "permissions", "environment", "steps"];
const DEPLOY_RUNS_ON = "ubuntu-latest";

function lintPagesDeployJob(job: Json): string[] {
  const problems: string[] = [];
  const perms = job.permissions;
  const keys = perms !== null && typeof perms === "object" && !Array.isArray(perms) ? Object.keys(perms).sort() : [];
  const p = asObject(perms);
  const exact = keys.length === 2 && keys[0] === "id-token" && keys[1] === "pages" && p["id-token"] === "write" && p.pages === "write";
  if (!exact) {
    problems.push(`job "${PAGES_DEPLOY_JOB}" must ask for exactly \`pages: write\` and \`id-token: write\` (the one write permission the repository allows, S-274 D-A), nothing more and nothing else`);
  }
  // S-275 F1: an allowlist of keys. `container`, `services`, `env` (NODE_OPTIONS), `defaults`, `uses` (a reusable workflow) and any other key
  // could run foreign code beside the write token without a single `run:` step. `runs-on` is pinned too (not self-hosted).
  const keysAllowed = Object.keys(job).every((k) => DEPLOY_JOB_KEYS.includes(k)) && job["runs-on"] === DEPLOY_RUNS_ON;
  if (!keysAllowed) {
    problems.push(`job "${PAGES_DEPLOY_JOB}" may only have the keys ${DEPLOY_JOB_KEYS.join(", ")} and must run on \`runs-on: ${DEPLOY_RUNS_ON}\` (anything else could run foreign code beside the write rights)`);
  }
  // Because this job holds write rights, it may run nothing but the official deploy action (no checkout, no npm, no script).
  const steps = Array.isArray(job.steps) ? (job.steps as unknown[]) : [];
  const only = steps.length === 1 ? asObject(steps[0]) : {};
  const keysOk = Object.keys(only).every((k) => k === "id" || k === "uses");
  const actionOk = typeof only.uses === "string" && only.uses.startsWith("actions/deploy-pages@");
  if (!keysOk || !actionOk) {
    problems.push(`job "${PAGES_DEPLOY_JOB}" may only run the official actions/deploy-pages action as its one step (no checkout, no npm, no run script, no \`with\`/\`env\`, no reusable workflow): it holds write rights`);
  }
  return problems;
}

/**
 * S-309 N2: the report card's gate is not a pair of npm lifecycle hooks (`prebuild`/`postbuild` are skipped by `ignore-scripts`, by `--ignore-scripts`,
 * and by anything that calls `next build` directly). It is three explicit steps of the job, in this order, each its own `run`, nothing after them that
 * could hide a failure, and a checkout with the whole git history (R4 walks it). Read from the parsed YAML, never from the text with a pattern.
 */
export const WEBSITE_GATE_STEPS = ["npm run check:record", "npx next build", "npm run check:export"] as const;
export const CI_WORKFLOW_PATH = ".github/workflows/ci.yml";
export const WEBSITE_GATE_JOBS: Record<string, { job: string; beforeUpload: boolean }> = {
  [PAGES_WORKFLOW_PATH]: { job: "build", beforeUpload: true },
  [CI_WORKFLOW_PATH]: { job: "website", beforeUpload: false },
};
const GATE_ENV_FORBIDDEN = /^(?:CI|RECORD_HISTORY_OPTIONAL|NODE_OPTIONS)$|^npm_config_/i;

export function lintWebsiteGate(name: string, text: string, jobName: string, { beforeUpload = false }: { beforeUpload?: boolean } = {}): string[] {
  const problems: string[] = [];
  const add = (msg: string) => problems.push(`${name}: ${msg}`);
  let wf: Json;
  try {
    wf = asObject(yaml.load(text));
  } catch (e) {
    return [`${name}: does not parse as YAML (${(e as Error).message.split("\n")[0]})`];
  }
  const jobs = asObject(wf.jobs);
  if (!(jobName in jobs)) return [`${name}: has no job "${jobName}" (the website gate must run there)`];
  const job = asObject(jobs[jobName]);
  const steps = Array.isArray(job.steps) ? (job.steps as unknown[]).map(asObject) : [];
  const where = `job "${jobName}"`;
  const off = (v: unknown) => v === undefined || v === false;

  if (!off(job["continue-on-error"])) add(`${where} has continue-on-error (a failing check would not stop the job)`);
  if (job.if !== undefined) add(`${where} has an \`if:\` (the job could be skipped with the checks in it)`);
  for (const [level, env] of [["the workflow", wf.env], [where, job.env], ...steps.map((s, i) => [`step ${i + 1} of ${where}`, s.env] as const)] as const) {
    for (const key of Object.keys(asObject(env))) if (GATE_ENV_FORBIDDEN.test(key)) add(`${level} sets \`${key}\` (it could switch the history rule or the npm scripts off)`);
  }
  // [S-311 N2-lint] GitHub runs every `run:` of a job through `defaults.run.shell` ("true {0}" turns each check into a command that exits 0). A step-level `shell` is refused
  // below; the same word one level up (the gate job, or the whole workflow) is refused here.
  const defaultShell = (d: unknown) => asObject(asObject(d).run).shell;
  if (defaultShell(wf.defaults) !== undefined) add("the workflow sets `defaults.run.shell` (every `run:` step of the gate job would run through it, and the exit code of a check could be swallowed)");
  if (defaultShell(job.defaults) !== undefined) add(`${where} sets \`defaults.run.shell\` (every \`run:\` step of the job would run through it, and the exit code of a check could be swallowed)`);

  const checkout = steps.find((s) => typeof s.uses === "string" && s.uses.startsWith("actions/checkout@"));
  if (!checkout) add(`${where} has no actions/checkout step`);
  else if (String(asObject(checkout.with)["fetch-depth"]) !== "0") add(`${where}: the checkout is not \`fetch-depth: 0\` (R4 walks the ledger's whole git history; a shallow clone cannot be compared)`);

  const at = WEBSITE_GATE_STEPS.map((cmd) => {
    const found = steps.flatMap((s, i) => (typeof s.run === "string" && s.run.trim() === cmd ? [i] : []));
    if (found.length !== 1) add(`${where} must have exactly one step whose whole \`run:\` is \`${cmd}\` (found ${found.length}); no \`||\`, no extra flags, no lifecycle hook doing it for you`);
    return found[0] ?? -1;
  });
  for (const i of at.filter((x) => x >= 0)) {
    const s = steps[i];
    const label = `the step \`${String(s.run).trim()}\` of ${where}`;
    if (s["working-directory"] !== "website") add(`${label} must run with \`working-directory: website\``);
    if (s.if !== undefined) add(`${label} has an \`if:\` (it could be skipped)`);
    if (!off(s["continue-on-error"])) add(`${label} has continue-on-error (a failure would not stop the job)`);
    if (s.shell !== undefined) add(`${label} sets a \`shell\` (the exit code of the command could be swallowed)`);
  }
  if (at.every((x) => x >= 0) && !(at[0] < at[1] && at[1] < at[2])) add(`${where}: the steps must run in this order: ${WEBSITE_GATE_STEPS.join(", then ")}`);
  const firstGate = Math.min(...at.filter((x) => x >= 0), Infinity);
  const install = steps.findIndex((s) => typeof s.run === "string" && /^npm ci( |$)/.test(s.run.trim()) && s["working-directory"] === "website");
  if (install < 0 || install > firstGate) add(`${where} must run \`npm ci\` in website/ before the checks`);
  if (beforeUpload) {
    const upload = steps.findIndex((s) => typeof s.uses === "string" && s.uses.startsWith("actions/upload-pages-artifact@"));
    if (upload < 0) add(`${where} has no actions/upload-pages-artifact step`);
    else if (at.some((x) => x < 0 || x > upload)) add(`${where}: all three checks must run BEFORE actions/upload-pages-artifact (a failure must stop the upload)`);
  }
  return problems;
}

/** Rules that hold for EVERY workflow in the repository. `name` is the repo-relative path (`.github/workflows/ci.yml`) for the real files. */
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

  const gate = WEBSITE_GATE_JOBS[name];
  if (gate) problems.push(...lintWebsiteGate(name, text, gate.job, { beforeUpload: gate.beforeUpload }));

  if ("pull_request_target" in triggers) add("uses pull_request_target (it runs fork code with secrets and a write token)");

  if ("pull_request" in triggers && /\$\{\{\s*secrets[.[]/.test(text)) {
    add("is a pull-request workflow and refers to secrets.* (a fork's pull request must not be able to read anything)");
  }

  for (const uses of usesOf(wf)) {
    if (!isPinned(uses)) add(`"uses: ${uses}" is not pinned to a 40-character commit SHA (a tag can be moved by someone else)`);
  }

  // S-275 F1: a workflow-level `env` (NODE_OPTIONS, LD_PRELOAD) or `defaults` reaches the write job too. pages.yml has neither (the build job keeps its own `env`).
  if (name === PAGES_WORKFLOW_PATH) {
    for (const key of ["env", "defaults"]) {
      if (key in wf) add(`has a workflow-level "${key}" (it would reach the deploy job that holds write rights; put it on the build job)`);
    }
  }

  const perms = wf.permissions;
  if (perms === undefined) add("has no top-level `permissions:` (the default token may be able to write)");
  else if (/\bwrite\b/.test(JSON.stringify(perms))) add("asks for a write permission");
  for (const [jobName, job] of Object.entries(asObject(wf.jobs))) {
    const jp = asObject(job).permissions;
    if (name === PAGES_WORKFLOW_PATH && jobName === PAGES_DEPLOY_JOB) {
      // S-274 D-A: the ONE exception. This job, in this file, may ask for exactly these two writes and run exactly one official action.
      for (const problem of lintPagesDeployJob(asObject(job))) add(problem);
      continue;
    }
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

/**
 * The M5 built-server gates must run in CI, not only by hand (S-135 F4; tests 58, 60 and 64). Returns plain-words problems (empty = fine).
 * `ci` is the text of .github/workflows/ci.yml, `pkg` the text of package.json. The job must: run `npm ci`, run the hosted-gate script (real
 * docker build, and its canary), build clean, and only then run the callback-logging script (built, dev and canary).
 */
export function lintM5BuiltChecks(ci: string, pkg: string): string[] {
  const problems: string[] = [];
  let workflow: Json;
  let scripts: Json;
  try {
    workflow = asObject(yaml.load(ci));
    scripts = asObject(asObject(JSON.parse(pkg)).scripts);
  } catch (err) {
    return [`cannot read ci.yml or package.json: ${(err as Error).message.split("\n")[0]}`];
  }
  const want: [string, RegExp][] = [
    ["check:hosted-gate", /^node scripts\/check-hosted-gate\.mjs$/],
    ["check:callback-logging", /^node scripts\/check-callback-logging\.mjs$/],
  ];
  for (const [name, re] of want) {
    if (typeof scripts[name] !== "string" || !re.test(scripts[name] as string)) problems.push(`package.json script "${name}" must run the script it is named after`);
  }
  const runs: string[] = [];
  for (const [jobName, job] of Object.entries(asObject(workflow.jobs))) {
    const steps = asObject(job).steps;
    if (!Array.isArray(steps)) continue;
    const list = steps.map((s) => (typeof asObject(s).run === "string" ? (asObject(s).run as string).trim() : ""));
    if (list.some((r) => /check:hosted-gate/.test(r))) {
      runs.push(...list.map((r) => `${jobName}: ${r}`));
      const at = (re: RegExp) => list.findIndex((r) => re.test(r));
      const gate = at(/^npm run check:hosted-gate -- --docker$/);
      const canary = at(/^npm run check:hosted-gate -- --canary$/);
      const build = list.lastIndexOf("npm run build");
      const logging = at(/^npm run check:callback-logging$/);
      const loggingDev = at(/^npm run check:callback-logging -- --dev$/);
      const loggingCanary = at(/^npm run check:callback-logging -- --canary$/);
      if (at(/^npm ci( |$)/) < 0) problems.push(`${jobName}: no \`npm ci\` step`);
      if (gate < 0) problems.push(`${jobName}: no step runs the hosted gate with the real Docker build (npm run check:hosted-gate -- --docker)`);
      if (canary < 0) problems.push(`${jobName}: no step runs the hosted gate canary (npm run check:hosted-gate -- --canary)`);
      if (logging < 0) problems.push(`${jobName}: no step runs the built-server check (npm run check:callback-logging)`);
      if (loggingDev < 0) problems.push(`${jobName}: no step runs the dev-server check (npm run check:callback-logging -- --dev)`);
      if (loggingCanary < 0) problems.push(`${jobName}: no step runs the logging canary (npm run check:callback-logging -- --canary)`);
      if (logging >= 0 && (build < 0 || build > logging || build < Math.max(gate, canary))) {
        problems.push(`${jobName}: the clean \`npm run build\` must come after the hosted gate runs and before the built-server check (the gate leaves a build with its dummy file)`);
      }
      return problems;
    }
  }
  if (runs.length === 0) problems.push("no job in ci.yml runs `npm run check:hosted-gate`");
  return problems;
}
