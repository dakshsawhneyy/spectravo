// Three source rules of M5 slices S1 and A1, as functions over {path, text} so a test can run them on the real files AND on a canary that
// breaks the rule (a lint that is never shown a violation proves nothing):
//
//   modeRuleViolations        test 57  the deployment mode is read in ONE file, the word for the other mode appears only there (and
//                                      under src/hosted/**), and no feature file asks "which mode am I".
//   appKeysReaderViolations   test 59  platform_apps and client_secret_enc are touched ONLY by src/lib/platform-apps.ts (and declared
//                                      in src/db/schema.ts). One reader means one place to add the hosted resolver, and one place
//                                      where a secret is decrypted.
//   ssrfViolations            test 66  the first argument of providerFetch in the X / LinkedIn provider code and in src/lib/oauth/** is
//                                      built from the fixed host table (platformUrl / PLATFORM_HOSTS), never from user input.
//
// Test files and src/repo-safety/** are not scanned (they have to spell the words they forbid).
import { readFileSync } from "node:fs";
import path from "node:path";
import { listRepoFiles, repoRoot } from "./repo";

export type SourceFile = { path: string; text: string };

const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const isTest = (p: string) => /\.test\.[cm]?[jt]sx?$/.test(p) || /\.breakit\.test\./.test(p);

/** The real, shipped source: every file under src/ except tests and src/repo-safety/. */
export function shippedSource(root: string = repoRoot): SourceFile[] {
  return listRepoFiles(root)
    .filter((f) => f.startsWith("src/") && SOURCE.test(f) && !isTest(f) && !f.startsWith("src/repo-safety/"))
    .map((f) => ({ path: f, text: readFileSync(path.join(root, f), "utf8") }));
}

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

// ---- test 57 ------------------------------------------------------------------------------------------------------------------------

const MODE_FILE = "src/lib/deployment-mode.ts";
/** the other mode's name, built at run time so this file does not hold the literal either */
const HOSTED = ["hos", "ted"].join("");

export function modeRuleViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  const quoted = new RegExp(`(["'\`])${HOSTED}\\1`);
  for (const f of files) {
    if (f.path === MODE_FILE) continue;
    const code = stripComments(f.text);
    if (/SPECTRAVO_MODE/.test(code)) out.push(`${f.path}: reads or names SPECTRAVO_MODE (only ${MODE_FILE} may)`);
    if (!f.path.startsWith("src/hosted/") && quoted.test(code)) out.push(`${f.path}: spells the literal "${HOSTED}" (only ${MODE_FILE} and src/hosted/** may)`);
    if (/\bdeploymentMode\b/.test(code)) out.push(`${f.path}: imports or calls deploymentMode() (ask modePolicy() for a capability instead)`);
    if (/\bmodePolicy\(\)\s*\.\s*mode\b/.test(code) || /\bpolicy\s*\.\s*mode\b/.test(code)) out.push(`${f.path}: branches on the mode itself (use a modePolicy() field)`);
  }
  return out;
}

// ---- test 59 ------------------------------------------------------------------------------------------------------------------------

const APP_KEYS_FILES = new Set(["src/lib/platform-apps.ts", "src/db/schema.ts"]);

export function appKeysReaderViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    if (APP_KEYS_FILES.has(f.path)) continue;
    const code = stripComments(f.text);
    const hit = code.match(/\bplatform_apps\b|\bclient_secret_enc\b|\bclientSecretEnc\b|\bplatformApps\b/);
    if (hit) out.push(`${f.path}: touches ${hit[0]} (only src/lib/platform-apps.ts may read or write the user's app keys)`);
  }
  return out;
}

// ---- test 66 ------------------------------------------------------------------------------------------------------------------------

// S-283 (design 2.1a): the analytics reader for Bluesky's public host is in scope too, and may build its address from readUrl() / READ_HOSTS.
// [S-284 L4] Every file named atproto-metrics*.ts is a reader (a second file cannot dodge the rule), and src/lib/analytics/** (the planner and the
// ledger) may not reach providerFetch at all (ANALYTICS_NO_PLATFORM below).
const SSRF_SCOPE = (p: string) =>
  !isTest(p) && (/^src\/providers\/(?:x|linkedin|atproto-metrics)[^/]*\.ts$/.test(p) || p.startsWith("src/lib/oauth/"));
const ANALYTICS_NO_PLATFORM = (p: string) => !isTest(p) && p.startsWith("src/lib/analytics/");

/** The text of the first argument of a call whose opening parenthesis is at `open`, or null when the call is not closed. */
function firstArgument(text: string, open: number): string | null {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open + 1; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote && quote !== "`") quote = null;
      else if (quote === "`" && c === "`") quote = null;
      else if (quote === "`" && c === "$" && text[i + 1] === "{") {
        // a template expression: skip to its matching brace, so a comma or quote inside it does not end the argument
        let d = 0;
        for (i += 1; i < text.length; i++) {
          if (text[i] === "{") d++;
          else if (text[i] === "}" && --d === 0) break;
        }
      }
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return text.slice(open + 1, i);
      depth--;
    } else if (c === "," && depth === 0) return text.slice(open + 1, i);
  }
  return null;
}

export function ssrfViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    if (ANALYTICS_NO_PLATFORM(f.path)) {
      const code = stripComments(f.text);
      if (/provider-http|\bproviderFetch\b/.test(code)) out.push(`${f.path}: src/lib/analytics/** never calls a platform (no provider-http import, no providerFetch); the readers in src/providers/atproto-metrics*.ts are handed to the worker`);
      continue;
    }
    if (!SSRF_SCOPE(f.path)) continue;
    const code = stripComments(f.text);
    for (const m of code.matchAll(/\bproviderFetch\s*\(/g)) {
      const arg = firstArgument(code, m.index! + m[0].length - 1);
      if (arg === null || !/\bplatformUrl\s*\(|\bPLATFORM_HOSTS\b|\breadUrl\s*\(|\bREAD_HOSTS\b/.test(arg)) {
        out.push(`${f.path}: providerFetch(${(arg ?? "?").trim().slice(0, 60)}...) is not built from platformUrl() / PLATFORM_HOSTS (or readUrl() / READ_HOSTS)`);
      }
    }
  }
  return out;
}

// ---- test 60 (3) --------------------------------------------------------------------------------------------------------------------

/** No file outside src/hosted/** may import from it (the directory does not exist in M5; M11 may add it, and this rule must already hold). */
export function hostedImportViolations(files: SourceFile[]): string[] {
  const out: string[] = [];
  const spec = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(["'`])([^"'`]*)\1/g;
  for (const f of files) {
    if (f.path.startsWith("src/hosted/")) continue;
    const code = stripComments(f.text);
    for (const m of code.matchAll(spec)) {
      if (/(^|[/@])hosted(\/|$)/.test(m[2]) || /(^|\/)src\/hosted(\/|$)/.test(m[2])) out.push(`${f.path}: imports "${m[2]}" (code outside src/hosted/** must not reach it)`);
    }
  }
  return out;
}
