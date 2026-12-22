// M5a A4, S-169 L4 (mutant K3): "Check what I pasted" is LOCAL. It runs in the browser on the two boxes and must never send, store or log what was typed:
// the promise on the page ("This only looks at what you typed. It does not ask LinkedIn") and in the wizard's step 6.
//
// Three guards, so that a network call added later fails here and not in somebody's browser:
//  1. RUN IT: every function the browser runs for that button is called over a grid of inputs with every way of reaching the network replaced by
//     a recorder (fetch, XMLHttpRequest, WebSocket, EventSource, navigator.sendBeacon, console). Zero calls, and no answer repeats the secret.
//  2. READ IT: the files the button's component pulls in (its whole import graph, followed from the source) hold no network call, no Node module, no
//     server-only import, and no environment read.
//  3. THE GRAPH IS FIXED: the list of those files is pinned, so a new import (which could carry a network call in) is a decision, not an accident.
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkPasted, checkPastedNote, keyMix, keyMixText, savedIdHint } from "./wizard-model";

const SECRET = ["Zq", "Rt-q9", "w8e7r6", "Yh3kL"].join("");

describe("K3: Check what I pasted makes no network call and repeats no secret (run it)", () => {
  const calls: string[] = [];
  const stubAll = () => {
    const rec = (name: string) =>
      function recorded() {
        calls.push(name);
        throw new Error(`${name} must not be used by Check what I pasted`);
      };
    vi.stubGlobal("fetch", rec("fetch"));
    vi.stubGlobal("XMLHttpRequest", rec("XMLHttpRequest"));
    vi.stubGlobal("WebSocket", rec("WebSocket"));
    vi.stubGlobal("EventSource", rec("EventSource"));
    vi.stubGlobal("navigator", { sendBeacon: rec("sendBeacon") });
    for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(() => void calls.push(`console.${m}`));
  };
  afterEach(() => {
    calls.length = 0;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const ids = ["", "   ", "tiny", "86abcdEFGH1234", "86abcdEFGH1234 ", "a b", "\"quoted\"", "x".repeat(600), SECRET];
  const secrets = ["", SECRET, `${SECRET} tail`, `'${SECRET}'`, "86abcdEFGH1234", "y".repeat(513), "line\nbreak"];

  it("a grid of 63 input pairs, for both platforms: nothing leaves the page (fetch, XMLHttpRequest, WebSocket, EventSource, sendBeacon), nothing is logged", () => {
    stubAll();
    let n = 0;
    for (const name of ["LinkedIn", "X"]) {
      for (const clientId of ids) {
        for (const clientSecret of secrets) {
          const r = checkPasted(name, { clientId, clientSecret });
          checkPastedNote(name);
          keyMix({ clientId, clientSecret }, { clientId: "86abcdEFGH1234", clientSecret: SECRET });
          expect(r.lines.length).toBeGreaterThan(0);
          n++;
        }
      }
    }
    for (const v of ids) savedIdHint(v);
    keyMixText("same");
    expect(n).toBe(2 * ids.length * secrets.length);
    expect(calls).toEqual([]);
  });

  it("no answer of Check what I pasted contains the secret, or any 6 characters of it", () => {
    stubAll();
    for (const name of ["LinkedIn", "X"]) {
      for (const clientId of ids) {
        for (const clientSecret of secrets) {
          const text = [...checkPasted(name, { clientId, clientSecret }).lines.map((l) => l.text), checkPastedNote(name)].join("\n");
          for (const piece of [SECRET, ...Array.from({ length: SECRET.length - 5 }, (_, i) => SECRET.slice(i, i + 6))]) expect(text).not.toContain(piece);
          expect(text).not.toContain("y".repeat(10));
          expect(text).not.toContain("x".repeat(10));
        }
      }
    }
    expect(calls).toEqual([]);
  });
});

// ---- 2 + 3: read the files the button pulls into the browser ----------------------------------------------------------------------------
const ROOT = process.cwd();
const resolveImport = (from: string, spec: string): string | null => {
  const base = spec.startsWith("@/") ? path.join(ROOT, "src", spec.slice(2)) : spec.startsWith(".") ? path.join(path.dirname(from), spec) : null;
  if (!base) return null;
  for (const ext of [".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    try {
      readFileSync(base + ext);
      return base + ext;
    } catch {
      /* next */
    }
  }
  return null;
};
/** Every file reachable from `entry` by import / export-from / dynamic import. Packages (react, node:...) are returned separately. */
function graph(entry: string) {
  const files = new Set<string>();
  const packages = new Set<string>();
  const dynamic: string[] = [];
  const walk = (file: string) => {
    if (files.has(file)) return;
    files.add(file);
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']/g)) {
      const spec = (m[1] ?? m[2])!;
      const target = resolveImport(file, spec);
      if (target) walk(target);
      else packages.add(spec);
    }
    for (const m of src.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)) dynamic.push(`${path.relative(ROOT, file)}: ${m[1]}`);
  };
  walk(path.join(ROOT, entry));
  return { files: [...files].map((f) => path.relative(ROOT, f).replace(/\\/g, "/")).sort(), packages: [...packages].sort(), dynamic };
}

describe("K3: Check what I pasted makes no network call (read it)", () => {
  const g = graph("src/components/wizard/check-pasted.tsx");
  it("the files the button pulls into the browser are exactly these (a new import is a decision: add it here after reading it)", () => {
    expect(g.files).toEqual([
      "src/components/wizard/check-pasted.tsx",
      "src/lib/connections-countdown.ts",
      "src/lib/schedule-time.ts",
      "src/wizard/types.ts",
      "src/wizard/wizard-model.ts",
    ]);
    expect(g.packages).toEqual(["react"]);
    expect(g.dynamic).toEqual([]);
  });
  it("none of them can reach the network, the disk, the database or the environment", () => {
    for (const f of g.files) {
      const src = readFileSync(path.join(ROOT, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
      expect(src, f).not.toMatch(/\bfetch\s*\(|globalThis\.fetch|\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b|\bsendBeacon\b|\bimport\s*\(|\brequire\s*\(/);
      expect(src, f).not.toMatch(/from\s+["'](node:|fs|http|https|net|dns|child_process|pg)\b/);
      expect(src, f).not.toMatch(/process\.env|localStorage|sessionStorage|document\.cookie|navigator\./);
      expect(src, f).not.toMatch(/["']use server["']/);
      expect(src, f).not.toMatch(/console\.(log|info|warn|error|debug)/);
    }
  });
  it("the button's component reads only the two boxes by id and hands them to checkPasted; it posts no form and calls no action", () => {
    const src = readFileSync(path.join(ROOT, "src/components/wizard/check-pasted.tsx"), "utf8");
    expect(src).toContain("checkPasted(name, { clientId: value(idBox), clientSecret: value(secretBox) })");
    expect(src).not.toMatch(/<form|action=|formAction|useActionState|useFormStatus|\.submit\(|requestSubmit/);
  });
});
