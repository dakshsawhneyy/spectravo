import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// S-131 F3 (CA1, CA2): recordCopyAction (src/app/compose-actions.ts) must trust the SESSION, never the browser, for the workspace. No test imported
// the action (it needs a signed-in request), so this reads the syntax tree: the same style as keys-wiring.test.ts. The database side (a copy of another
// workspace's post is refused, 20 rows a tab, repeats ignored) is in copies.int.test.ts.

const file = join(__dirname, "..", "app", "compose-actions.ts");
const sf = ts.createSourceFile("compose-actions.ts", readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const norm = (n: ts.Node) => n.getText().replace(/\s+/g, " ");

function fn(name: string): ts.FunctionDeclaration {
  let out: ts.FunctionDeclaration | undefined;
  sf.forEachChild((n) => {
    if (ts.isFunctionDeclaration(n) && n.name?.text === name) out = n;
  });
  if (!out) throw new Error(`no function ${name}`);
  return out;
}
const action = fn("recordCopyAction");
const body = (action.body as ts.Block).statements;

describe("recordCopyAction takes the workspace from the signed-in user, after the signed-in check", () => {
  it("the first two statements are: const user = await getCurrentUser(); if (!user) return SIGNED_OUT;", () => {
    expect(norm(body[0])).toBe("const user = await getCurrentUser();");
    expect(norm(body[1])).toBe("if (!user) return SIGNED_OUT;");
  });
  it("it calls recordCopy exactly once, after that guard, with workspaceId: user.workspaceId", () => {
    const calls: ts.CallExpression[] = [];
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === "recordCopy") calls.push(n);
      ts.forEachChild(n, visit);
    };
    visit(action);
    expect(calls).toHaveLength(1);
    const iCall = body.findIndex((s) => s.getText().includes("recordCopy("));
    expect(iCall).toBeGreaterThan(1);
    const arg = calls[0].arguments[0] as ts.ObjectLiteralExpression;
    expect(ts.isObjectLiteralExpression(arg)).toBe(true);
    const props = Object.fromEntries(arg.properties.filter(ts.isPropertyAssignment).map((p) => [p.name.getText(), norm(p.initializer)]));
    expect(props.workspaceId).toBe("user.workspaceId");
    expect(Object.keys(props).sort()).toEqual(["platform", "postId", "text", "workspaceId"]);
  });
  it("nothing in the function reads a workspace from the request (no req.workspaceId, no destructuring of it)", () => {
    const text = norm(action);
    expect(text).not.toMatch(/req\.workspace|workspaceId\s*[,}]\s*=\s*req|\{[^}]*workspaceId[^}]*\}\s*=\s*req/);
    // the only `workspaceId` is the one property of the call, fed from user
    expect(text.match(/workspaceId/g)).toHaveLength(2); // `workspaceId: user.workspaceId`
  });
  it("every other action in the file keeps the same two-line guard (so this is the file's rule, not a one-off)", () => {
    for (const name of ["saveDraftAction", "recordSuggestionAction", "resolveSuggestionAction", "recordCopyAction"]) {
      const stmts = (fn(name).body as ts.Block).statements;
      expect(norm(stmts[0]), name).toBe("const user = await getCurrentUser();");
      expect(norm(stmts[1]), name).toBe("if (!user) return SIGNED_OUT;");
    }
  });
});
