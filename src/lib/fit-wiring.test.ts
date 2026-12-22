import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// S-128 F3: "never automatic" has to be guarded by something that sees INSERTED code. The earlier test counted `openFit(` in one file's text,
// so a new `useEffect(() => openFit(...))` slipped past it (the Skeptic's mutation UF5). These tests read the SYNTAX TREE of every file of the
// composer: where a suggestion can be made, where one can be applied, and what each part of the screen is allowed to pass to the panel.
// Honest limit: this is not a browser test (the repo has no jsdom or Playwright; adding one needs Daksh's approval). It cannot see a call made
// through a new name it has never heard of; the guarded names below are the ones that make or apply a suggestion.

const root = join(__dirname, "..", "components", "composer");
const files = readdirSync(root).filter((f) => /\.tsx?$/.test(f));
const parse = (f: string) => ts.createSourceFile(f, readFileSync(join(root, f), "utf8"), ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const trees = new Map(files.map((f) => [f, parse(f)]));

const HOOKS = new Set(["useEffect", "useLayoutEffect", "useInsertionEffect", "useMemo", "useSyncExternalStore", "useDeferredValue", "useCallback", "useReducer", "useState"]);

/** the name a function is known by: `const name = () => ...`, `name: () => ...`, or `jsx:onClick` for an arrow inside a JSX attribute; else "anonymous" */
function labelOf(fn: ts.Node): string {
  const p = fn.parent;
  if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
  if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text;
  if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name)) return `prop:${p.name.text}`;
  if (ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent)) return `jsx:${p.parent.name.getText()}`;
  return "anonymous";
}
const isFn = (n: ts.Node): n is ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n);

type Site = { file: string; name: string; line: number; enclosing: string; inHook: string | null };
/** every call to `names` (f(...) or x.f(...)) in the composer's files, with the function around it and the hook it sits in, if any */
function callsTo(names: string[]): Site[] {
  const out: Site[] = [];
  for (const [file, sf] of trees) {
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        const callee = n.expression;
        const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
        if (names.includes(name)) {
          let enclosing = "";
          let inHook: string | null = null;
          for (let a: ts.Node | undefined = n.parent; a; a = a.parent) {
            if (isFn(a)) {
              if (!enclosing) enclosing = labelOf(a);
              const call = a.parent;
              if (ts.isCallExpression(call) && ts.isIdentifier(call.expression) && HOOKS.has(call.expression.text) && call.arguments.includes(a as ts.Expression)) inHook = call.expression.text;
            }
          }
          out.push({ file, name, line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, enclosing: enclosing || "render", inHook });
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return out;
}
const where = (s: Site[]) => s.map((x) => `${x.file}:${x.line} ${x.name} in ${x.enclosing}${x.inHook ? ` (inside ${x.inHook})` : ""}`);

describe("a suggestion is made only by a button press, and applied only by Accept (the syntax tree of the composer's files)", () => {
  it("the rules (fit, splitThread) are never called from the screen's files at all: only fit-actions.ts calls them", () => {
    expect(where(callsTo(["fit", "splitThread"]))).toEqual([]);
  });
  it("openFit is called from exactly three places: the 'Suggest a fit' button, the 'Split into a thread' button, and the tile/helper link", () => {
    const sites = callsTo(["openFit"]);
    expect(sites.map((s) => `${s.file} ${s.enclosing}`).sort()).toEqual(["composer.tsx jsx:onSplit", "composer.tsx jsx:onSuggest", "composer.tsx suggestFromTile"]);
  });
  it("suggestFromTile is only ever handed to the helper and the tiles as a click callback, never called", () => {
    expect(callsTo(["suggestFromTile"])).toEqual([]);
    const sf = trees.get("composer.tsx")!;
    const uses: string[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isIdentifier(n) && n.text === "suggestFromTile" && !(ts.isVariableDeclaration(n.parent) && n.parent.name === n)) {
        const attr = n.parent.parent;
        uses.push(ts.isJsxAttribute(attr) ? attr.name.getText() : `other:${n.parent.kind}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(uses).toEqual(["onSuggest", "onSuggest"]);
  });
  it("openSuggestion is called only inside the hook's openFit and again; acceptSuggestion only inside accept", () => {
    expect(callsTo(["openSuggestion"]).map((s) => `${s.file} ${s.enclosing}`).sort()).toEqual(["use-fit.ts again", "use-fit.ts openFit"]);
    expect(callsTo(["acceptSuggestion"]).map((s) => `${s.file} ${s.enclosing}`)).toEqual(["use-fit.ts accept"]);
  });
  it("no effect, memo, callback or state initialiser anywhere in the composer calls (or names) any of those: nothing opens or applies a suggestion by itself", () => {
    const guarded = ["openFit", "suggestFromTile", "openSuggestion", "acceptSuggestion", "accept", "fit", "splitThread", "acceptFit"];
    const bad: string[] = [];
    for (const [file, sf] of trees) {
      const visit = (n: ts.Node) => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && HOOKS.has(n.expression.text)) {
          for (const arg of n.arguments) {
            if (!isFn(arg)) continue;
            const inner = (m: ts.Node) => {
              if (ts.isIdentifier(m) && guarded.includes(m.text)) bad.push(`${file}:${sf.getLineAndCharacterOfPosition(m.getStart()).line + 1} ${m.text} used inside ${(n.expression as ts.Identifier).text}`);
              ts.forEachChild(m, inner);
            };
            inner(arg.body);
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    expect(bad).toEqual([]);
  });
  it("the one place a suggestion is written into a platform's text: acceptFit/undoFit are called only from fit-actions.ts, and the hook has ONE update call: the env passed to those steps", () => {
    expect(callsTo(["acceptFit", "undoFit"])).toEqual([]); // not from the screen's files
    const updates = callsTo(["update"]).filter((s) => s.file === "use-fit.ts");
    expect(updates.map((s) => s.enclosing)).toEqual(["prop:update"]);
  });
});

// S-130 N1 and N2 (the Skeptic's mutations X14 and X19 survived): two bits of wiring that no other test could see.
describe("the Undo message really pauses and the edits really survive Close (S-129 N1, N2)", () => {
  const norm = (n: ts.Node) => n.getText().replace(/\s+/g, " ");
  it("N1: composer.tsx hands <Toasts> the REAL hold and release from useToasts(), not a stand-in", () => {
    const sf = trees.get("composer.tsx")!;
    const toasts: ts.JsxSelfClosingElement[] = [];
    let destructured = "";
    const visit = (n: ts.Node) => {
      if (ts.isJsxSelfClosingElement(n) && n.tagName.getText() === "Toasts") toasts.push(n);
      if (ts.isVariableDeclaration(n) && n.initializer && ts.isCallExpression(n.initializer) && n.initializer.expression.getText() === "useToasts") destructured = norm(n.name);
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(toasts).toHaveLength(1);
    const attr = (name: string) => {
      const a = toasts[0].attributes.properties.filter(ts.isJsxAttribute).find((x) => x.name.getText() === name);
      return a?.initializer && ts.isJsxExpression(a.initializer) && a.initializer.expression ? norm(a.initializer.expression) : "(missing)";
    };
    expect(destructured).toBe("{ toasts, toast, closeToast, hold: holdToast, release: releaseToast }");
    expect(attr("onHold")).toBe("holdToast");
    expect(attr("onRelease")).toBe("releaseToast");
    expect(attr("toasts")).toBe("toasts");
    // and nothing else is passed that could shadow them
    expect(toasts[0].attributes.properties.filter(ts.isJsxSpreadAttribute)).toHaveLength(0);
    expect(toasts[0].attributes.properties.filter(ts.isJsxAttribute).map((a) => a.name.getText()).sort()).toEqual(["onHold", "onRelease", "toasts"]);
  });
  it("N1b: toasts.tsx really calls onHold and onRelease from the message's hover and focus (the other half of the same chain)", () => {
    const text = readFileSync(join(root, "toasts.tsx"), "utf8");
    for (const reason of ["hover", "focus"]) {
      expect(text).toMatch(new RegExp(`onHold\\(t\\.id, "${reason}"\\)`));
      expect(text).toMatch(new RegExp(`onRelease\\(t\\.id, "${reason}"\\)`));
    }
  });
  /** every `memory.current = <x>` in use-fit.ts, with the function it sits in */
  const memoryWrites = () => {
    const sf = trees.get("use-fit.ts")!;
    const out: string[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && norm(n.left) === "memory.current") {
        let enclosing = "render";
        for (let a: ts.Node | undefined = n.parent; a; a = a.parent) if (isFn(a)) { enclosing = labelOf(a); break; }
        out.push(`${enclosing}: ${norm(n.right)}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
  };
  it("N2: the parts' edits are written to memory in exactly one place (dismiss, from rememberEdits(open)) and let go in exactly one (again)", () => {
    expect(memoryWrites().sort()).toEqual(["again: null", "dismiss: rememberEdits(o)"]);
  });
  it("N2b: openFit hands that memory to openSuggestion (so a reopened panel shows the kept edits)", () => {
    const calls = callsTo(["openSuggestion"]).filter((s) => s.file === "use-fit.ts" && s.enclosing === "openFit");
    expect(calls).toHaveLength(1);
    const sf = trees.get("use-fit.ts")!;
    let args = "";
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "openSuggestion" && labelOfEnclosing(n) === "openFit") args = n.arguments.map(norm).join(" | ");
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(args).toBe("env | platform | kind | ++counter.current | memory.current");
  });
  it("N2c: `again` (Ask again) is the one that throws edits away, and it does so BEFORE it opens the new suggestion", () => {
    const text = readFileSync(join(root, "use-fit.ts"), "utf8").replace(/\s+/g, " ");
    expect(text).toMatch(/const again = \(\) => \{[^}]*memory\.current = null;[^}]*setOpen\(openSuggestion\(/);
  });
});

/** the name of the nearest function around a node */
function labelOfEnclosing(n: ts.Node): string {
  for (let a: ts.Node | undefined = n.parent; a; a = a.parent) if (isFn(a)) return labelOf(a);
  return "render";
}

describe("what the composer hands the suggestion panel", () => {
  const sf = trees.get("composer.tsx")!;
  const fitAreas: ts.JsxSelfClosingElement[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxSelfClosingElement(n) && n.tagName.getText() === "FitArea") fitAreas.push(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  it("<FitArea> is drawn once, from the data through fitAreaState(...) and nothing else of its own: no platform, text, readOnly, canSplit or splitEnabled written by hand", () => {
    expect(fitAreas).toHaveLength(1);
    const attrs = fitAreas[0].attributes.properties;
    const spread = attrs.filter(ts.isJsxSpreadAttribute);
    expect(spread).toHaveLength(1);
    expect(spread[0].expression.getText().replace(/\s+/g, " ")).toBe('fitAreaState(picked, { body: tab?.body ?? "", connected: !!tab?.connected }, view.editor.readOnly)');
    const names = attrs.filter(ts.isJsxAttribute).map((a) => a.name.getText());
    for (const forbidden of ["platform", "text", "readOnly", "canSplit", "splitEnabled"]) expect(names).not.toContain(forbidden);
    expect(names.sort()).toEqual(["onAccept", "onAgain", "onCopyAll", "onCopyPart", "onDismiss", "onEditPart", "onSplit", "onSuggest", "open", "panelRef"]);
  });
  it("the panel goes to the platform's own box (EachView), never to the all-platforms tiles; the tile link switches ON and picks that platform before it opens", () => {
    const text = sf.getFullText().replace(/\s+/g, " ");
    expect(text).toMatch(/<EachView[\s\S]*fit=\{fitSlot\}[\s\S]*\) : \( <AllView/);
    expect(text).not.toMatch(/<AllView[^>]*fit=/);
    expect(text).toContain("picked && view.editor ? (");
    expect(text).toMatch(/const suggestFromTile = \(p: PlatformId\) => \{ update\(setMode\(model, "fit"\)\); setPicked\(p\); fitUi\.openFit\(p, "fit"\); \};/);
    const views = readFileSync(join(root, "v3-views.tsx"), "utf8");
    expect(views).not.toMatch(/FitArea|openFit/);
  });
});
