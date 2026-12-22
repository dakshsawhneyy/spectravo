import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// S-130 S6: the screen's side of the keyboard and of "schedule what was SAVED", read from the syntax tree of composer.tsx (the repo has no jsdom or
// Playwright; the real browser runs are in work/builder/s130-report.md). What each key MEANS is composer-keys.ts (tested by calling it).
// Honest limit: a syntax test cannot see a call made through a name it has never heard of.

const file = join(__dirname, "..", "components", "composer", "composer.tsx");
const sf = ts.createSourceFile("composer.tsx", readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const norm = (n: ts.Node) => n.getText().replace(/\s+/g, " ");

function findConstFn(name: string): ts.ArrowFunction {
  let out: ts.ArrowFunction | undefined;
  const visit = (n: ts.Node) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer && ts.isArrowFunction(n.initializer)) out = n.initializer;
    ts.forEachChild(n, visit);
  };
  visit(sf);
  if (!out) throw new Error(`no function ${name} in composer.tsx`);
  return out;
}
function identifiersIn(n: ts.Node): string[] {
  const out: string[] = [];
  const visit = (m: ts.Node) => {
    if (ts.isIdentifier(m)) out.push(m.text);
    ts.forEachChild(m, visit);
  };
  visit(n);
  return out;
}
function calls(n: ts.Node, name: string): ts.CallExpression[] {
  const out: ts.CallExpression[] = [];
  const visit = (m: ts.Node) => {
    if (ts.isCallExpression(m) && ((ts.isIdentifier(m.expression) && m.expression.text === name) || (ts.isPropertyAccessExpression(m.expression) && m.expression.name.text === name))) out.push(m);
    ts.forEachChild(m, visit);
  };
  visit(n);
  return out;
}

describe("the key handler only asks keyAction and acts on the answer", () => {
  // the one keydown listener
  const keydown: ts.CallExpression[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === "addEventListener" && ts.isStringLiteral(n.arguments[0]) && (n.arguments[0] as ts.StringLiteral).text === "keydown") keydown.push(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);

  it("there is exactly one keydown listener on the screen", () => {
    expect(keydown).toHaveLength(1);
  });
  const handler = keydown[0]?.arguments[1] as ts.Identifier | undefined;
  const onKey = (() => {
    let out: ts.ArrowFunction | undefined;
    const v = (n: ts.Node) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === "onKey" && n.initializer && ts.isArrowFunction(n.initializer)) out = n.initializer;
      ts.forEachChild(n, v);
    };
    v(sf);
    return out!;
  })();
  it("it is the function onKey, and onKey asks keyAction with the facts of the screen (dialog, nothing left, busy, the switch, the order of the list)", () => {
    expect(handler && ts.isIdentifier(handler) ? handler.text : "").toBe("onKey");
    const ask = calls(onKey, "keyAction");
    expect(ask).toHaveLength(1);
    expect(norm(ask[0].arguments[0])).toBe("e");
    expect(norm(ask[0].arguments[1])).toBe('{ dialogOpen: !!document.querySelector("dialog[open]"), nothingLeft, busy, perPlatformOn: on, platforms: rowOrder }');
  });
  it("the screen's own code does not read a key itself (no Enter, no isComposing, no digit): all of it is keyAction's", () => {
    const text = onKey.getText();
    for (const banned of ["isComposing", "keyCode", ".ctrlKey", ".metaKey", ".altKey", '"Enter"', "'Enter'", "Digit"]) expect(text, banned).not.toContain(banned);
  });
  it("it calls preventDefault only after keyAction said the key is ours (a null answer returns BEFORE it)", () => {
    const body = (onKey.body as ts.Block).statements.map(norm);
    const iAsk = body.findIndex((s) => s.startsWith("const a = keyAction("));
    const iNull = body.findIndex((s) => s === "if (!a) return;");
    const iPrevent = body.findIndex((s) => s === "e.preventDefault();");
    expect(iAsk).toBeGreaterThanOrEqual(0);
    expect(iNull).toBe(iAsk + 1);
    expect(iPrevent).toBe(iNull + 1);
    expect(calls(onKey, "preventDefault")).toHaveLength(1);
  });
  it("Schedule is started from exactly one place in it: the 'schedule' answer; a platform is picked from exactly one: the 'pick' answer", () => {
    const text = onKey.getText().replace(/\s+/g, " ");
    expect(text).toContain('if (a.kind === "schedule") void go("later");');
    expect(text).toContain('else if (a.kind === "pick") pick(a.platform);');
    expect(calls(onKey, "go")).toHaveLength(1);
    expect(calls(onKey, "pick")).toHaveLength(1);
    expect(calls(onKey, "confirmGo")).toHaveLength(0); // the key never reaches the last step
    expect(calls(onKey, "moveDraftAction")).toHaveLength(0);
  });
});

describe("what Schedule works from is the SAVED draft the server confirmed, never what is in the box (Ctrl+Enter and the button are the same function)", () => {
  const go = findConstFn("go");
  const confirmGo = findConstFn("confirmGo");
  it("go() saves first (autosave.flush) and reads the model nowhere: its facts come from the saved draft", () => {
    const flush = calls(go, "flush");
    expect(flush).toHaveLength(1);
    expect(norm(flush[0])).toBe("autosave.flush()");
    const ids = identifiersIn(go.body);
    for (const live of ["model", "modelRef", "snap"]) expect(ids, live).not.toContain(live);
    expect(norm(calls(go, "modelFromDraft")[0])).toBe("modelFromDraft(saved, connectedMap)");
  });
  it("go() hands the review window the saved draft, and only calls setReview after every check", () => {
    const sets = calls(go, "setReview");
    expect(sets.map(norm)).toEqual(["setReview({ kind, saved, when })"]);
  });
  it("confirmGo() sends the revision and the texts of the draft the window SHOWED, and reads neither the model nor the autosave", () => {
    const ids = identifiersIn(confirmGo.body);
    for (const live of ["model", "modelRef", "autosave", "snap"]) expect(ids, live).not.toContain(live);
    const send = calls(confirmGo, "moveDraftAction");
    expect(send).toHaveLength(1);
    const arg = norm(send[0].arguments[0]);
    expect(arg).toContain("postId: saved.postId");
    expect(arg).toContain("revision: saved.revision");
    expect(arg).toContain("texts,");
    expect(norm(confirmGo.body)).toContain("const texts = Object.fromEntries(saved.tabs.map((t) => [t.id, t.body]));");
    expect(norm(confirmGo.body)).toContain("const { kind, saved, when: w } = review;");
  });
  it("the screen cannot start a second Schedule while one is running (busy, the open window, and the same-instant guard)", () => {
    expect(norm((go.body as ts.Block).statements[0])).toBe("if (busy || review || going.current) return;");
    expect(norm((go.body as ts.Block).statements[1])).toContain("going.current = true");
  });
});

describe("the 'copied' log (S-130 D) is written only after the browser said the copy worked", () => {
  const copyText = findConstFn("copyText");
  it("copyText waits for copyReport, says the message, returns before the log when ok is false, and logs the text that was put on the clipboard", () => {
    const text = norm(copyText.body);
    expect(calls(copyText, "copyReport")).toHaveLength(1);
    expect(calls(copyText, "recordCopyAction")).toHaveLength(1);
    // the order inside the callback: toast(message); if (!ok) return; ... recordCopyAction
    const iToast = text.indexOf("toast(message);");
    const iGuard = text.indexOf("if (!ok) return;");
    const iRecord = text.indexOf("recordCopyAction(");
    expect(iToast).toBeGreaterThan(-1);
    expect(iGuard).toBeGreaterThan(iToast);
    expect(iRecord).toBeGreaterThan(iGuard);
    expect(norm(calls(copyText, "recordCopyAction")[0].arguments[0])).toBe("{ postId: id, platform: p, text: copied }");
    expect(text).toContain("const copied = model.tabs[p].body;");
    expect(norm(calls(copyText, "copyReport")[0].arguments[0])).toBe("copied");
  });
  it("it is the only place the screen calls recordCopyAction (the thread-part copy buttons do not log: a part is not the tab's text)", () => {
    const all = calls(sf, "recordCopyAction");
    expect(all).toHaveLength(1);
  });
});

// ---- S-131 F3: two gaps the Skeptic's mutations found (C9: the hint was never checked on the screen; C15: the key effect could keep stale state) ----

describe("the keys hint is on the screen (S-131 C9)", () => {
  const found: ts.JsxElement[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isJsxElement(n)) {
      const attrs = n.openingElement.attributes.properties.filter(ts.isJsxAttribute);
      const val = (name: string) => {
        const a = attrs.find((x) => ts.isIdentifier(x.name) && x.name.text === name);
        return a?.initializer && ts.isStringLiteral(a.initializer) ? a.initializer.text : undefined;
      };
      if (n.openingElement.tagName.getText() === "p" && val("className") === "c3-keys" && val("data-testid") === "key-hint") found.push(n);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  it("exactly one <p className=\"c3-keys\" data-testid=\"key-hint\"> is drawn, and it shows the four KEY_HINT words in this order", () => {
    expect(found).toHaveLength(1);
    const inner = norm(found[0]).replace(/^<p[^>]*>/, "").replace(/<\/p>$/, "");
    expect(inner).toBe("<b>{KEY_HINT.label}:</b> {KEY_HINT.schedule} {KEY_HINT.pick} {KEY_HINT.fallback}");
  });
  it("it is always drawn (no condition around it): the page must not move when the switch flips", () => {
    for (let p: ts.Node | undefined = found[0]?.parent; p && !ts.isFunctionDeclaration(p); p = p.parent) {
      expect(ts.isConditionalExpression(p), `${ts.SyntaxKind[p.kind]}`).toBe(false);
      expect(ts.isIfStatement(p), `${ts.SyntaxKind[p.kind]}`).toBe(false);
      if (ts.isBinaryExpression(p)) expect([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]).not.toContain(p.operatorToken.kind);
    }
  });
});

describe("the key effect always sees the screen's current state (S-131 C15: it is not registered once with the first render's values)", () => {
  // the useEffect whose body adds the keydown listener
  const effects: ts.CallExpression[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "useEffect" && n.arguments[0] && n.arguments[0].getText().includes('addEventListener("keydown"')) effects.push(n);
    ts.forEachChild(n, visit);
  };
  visit(sf);
  it("there is exactly one such effect", () => {
    expect(effects).toHaveLength(1);
  });
  it("it has NO dependency list (it re-registers on every render), or a list that names everything onKey reads from the screen", () => {
    const e = effects[0];
    if (e.arguments.length === 1) return; // re-registered after every render: nothing can be stale
    expect(e.arguments).toHaveLength(2);
    const deps = e.arguments[1];
    expect(ts.isArrayLiteralExpression(deps)).toBe(true);
    const named = (deps as ts.ArrayLiteralExpression).elements.map((x) => x.getText());
    // everything the handler reads or calls that comes from the screen: the facts it hands keyAction, the two things it does, the Escape rule
    for (const need of ["nothingLeft", "busy", "on", "rowOrder", "go", "pick", "pkOpen"]) expect(named, need).toContain(need);
  });
  it("what the handler reads from the screen is a subset of what is listed above (so a new name added to onKey fails here, not in a browser)", () => {
    const fn = e0Body();
    const ids = new Set(identifiersIn(fn));
    for (const need of ["nothingLeft", "busy", "on", "rowOrder", "go", "pick", "pkOpen"]) expect(ids.has(need), need).toBe(true);
  });
  function e0Body(): ts.Node {
    return effects[0].arguments[0];
  }
});
