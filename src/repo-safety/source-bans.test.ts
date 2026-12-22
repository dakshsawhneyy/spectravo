import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BANNED_PROP, filesUsingBannedProp, sourceFilesToScan } from "./source-bans";

// Test 65 (lint half): hostile strings (a platform username, a pasted Client ID) are rendered ESCAPED, so raw-HTML injection is banned.
// React escapes by default; the prop in BANNED_PROP is the one switch that turns that off, and nothing needs it.
// S-122: the ban has NO exemptions. The one guard test that asserts the prop is absent (src/lib/composer-toggle-source.test.ts) builds the
// word at run time, so the scan has no file to skip.
describe("65 no raw-HTML prop in the source", () => {
  it("the banned word is the right one (built at run time here, so this file does not hold it either)", () => {
    expect(BANNED_PROP).toBe("dangerously" + "SetInnerHTML");
  });

  it("finds source files to check, tests included (no file is skipped because it is a test)", () => {
    const files = sourceFilesToScan();
    expect(files.length).toBeGreaterThan(10);
    expect(files).toContain("src/lib/composer-toggle-source.test.ts");
    expect(files.some((f) => f.endsWith(".tsx"))).toBe(true);
  });

  it("no file uses it", () => {
    expect(filesUsingBannedProp()).toEqual([]);
  });
});

describe("65 canary: the scan really catches it, in a folder it has never seen (real scan function, real files)", () => {
  /** A fresh folder (no git: it is walked) with the given files under it. */
  function withFiles(files: Record<string, string>, run: (root: string) => void): void {
    const root = mkdtempSync(path.join(tmpdir(), "spectravo-bancanary-"));
    try {
      for (const [f, content] of Object.entries(files)) {
        mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
        writeFileSync(path.join(root, f), content);
      }
      run(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  const use = `export function Bad({ html }: { html: string }) {\n  return <div ${BANNED_PROP}={{ __html: html }} />;\n}\n`;

  it("real use in a .tsx under src/ fails", () => {
    withFiles({ "src/components/bad.tsx": use }, (root) => expect(filesUsingBannedProp(root)).toEqual(["src/components/bad.tsx"]));
  });

  it("real use in a page fails, and so does one in a .test.tsx (tests are not exempt)", () => {
    withFiles({ "src/app/page.tsx": use, "src/components/bad.test.tsx": use }, (root) =>
      expect(filesUsingBannedProp(root).sort()).toEqual(["src/app/page.tsx", "src/components/bad.test.tsx"]),
    );
  });

  it("a mention in a string, a comment or a regex fails too (no 'just a string' exemption)", () => {
    withFiles(
      { "src/a.ts": `// ${BANNED_PROP}\n`, "src/b.ts": `export const s = "${BANNED_PROP}";\n`, "src/c.test.ts": `expect(x).not.toMatch(/${BANNED_PROP}/);\n` },
      (root) => expect(filesUsingBannedProp(root).sort()).toEqual(["src/a.ts", "src/b.ts", "src/c.test.ts"]),
    );
  });

  it("a guard test that builds the word at run time passes (that is what the real guard does), and a clean .tsx passes", () => {
    withFiles(
      {
        "src/lib/guard.test.ts": `const word = ["dangerously", "SetInner", "HTML"].join("");\nexpect(src).not.toMatch(new RegExp(word));\n`,
        "src/components/ok.tsx": "export const Ok = () => <p>{text}</p>;\n",
      },
      (root) => expect(filesUsingBannedProp(root)).toEqual([]),
    );
  });

  it("the .mts, .cts, .cjs and .mjs files are scanned too (S-123 N1); .json and .md are not source", () => {
    const js = `module.exports = { ${BANNED_PROP}: 1 };\n`;
    withFiles(
      { "src/a.mts": js, "src/b.cts": js, "src/c.cjs": js, "src/d.mjs": js, "src/e.js": js, "src/f.jsx": js, "src/g.d.ts": js, "src/h.json": js, "src/i.md": js },
      (root) => expect(filesUsingBannedProp(root).sort()).toEqual(["src/a.mts", "src/b.cts", "src/c.cjs", "src/d.mjs", "src/e.js", "src/f.jsx", "src/g.d.ts"]),
    );
  });

  it("files outside src/, and src/repo-safety/ (whose tests must spell the word), are not scanned", () => {
    withFiles({ "website/x.tsx": use, "src/repo-safety/y.test.ts": use }, (root) => expect(filesUsingBannedProp(root)).toEqual([]));
  });
});
