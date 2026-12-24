// Docs pages quote the app. Every quoted sentence (app-facts.ts) must still be in the app's own file.
// Where the files are read from (working tree or the commit the docs were written against) is explained in repo-source.ts.
import { describe, expect, it } from "vitest";
import { APP_FACTS, DOCS_WRITTEN_AGAINST, fact, quoted } from "./app-facts";
import { factFound, normalise } from "./facts-check";
import { readFromCommit, readRepoFile as read } from "./repo-source";

describe("the app's words quoted by the docs pages are really in the app", () => {
  it("every fact is found in its file (text) or really missing from it (absent)", () => {
    const problems: string[] = [];
    for (const f of APP_FACTS) {
      const body = read(f.file);
      if (body === null) {
        problems.push(`${f.id}: ${f.file} does not exist${readFromCommit ? ` at ${DOCS_WRITTEN_AGAINST.commit}` : ""}`);
        continue;
      }
      if ("text" in f) {
        if (!factFound(body, f.text)) problems.push(`${f.id}: not in ${f.file}: ${f.text.slice(0, 90)}`);
      } else if (f.absent.test(body)) problems.push(`${f.id}: ${f.file} now has what must be absent (${f.why})`);
    }
    expect(problems).toEqual([]);
  }, 30_000); // about 30 files are read with `git show`, one process each: 3.5 s alone on Windows, over the 5 s default when the whole suite runs at once (S-287)

  it("says where it looked, and the list is not tiny (not vacuous)", () => {
    expect(APP_FACTS.length).toBeGreaterThan(90);
    expect(typeof readFromCommit).toBe("boolean");
    // the repository's own files are readable one way or the other
    expect(read("install.sh")).toContain("main()");
    expect(read("README.md")).toContain("Spectravo");
  });

  it("ids are unique, and fact()/quoted() refuse an unknown id or an absent fact", () => {
    const ids = APP_FACTS.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(() => fact("no.such.fact")).toThrow(/unknown app fact/);
    expect(() => fact("x.noProvider")).toThrow(/absent/);
    expect(quoted("readme.backup")).toBe("Back up .env: if you lose the key, saved account tokens cannot be decrypted (you would reconnect your accounts).");
  });
});

describe("the finder itself", () => {
  it("finds a sentence that wraps over two lines, with entities and escaped quotes in the file", () => {
    const file = 'a { text: "Settings &gt; Privacy and\n   security  &gt; App passwords. It says \\"hi\\"." }';
    expect(factFound(file, 'Settings > Privacy and security > App passwords. It says "hi".')).toBe(true);
  });
  it("does not find a changed word, a missing sentence or an empty text (mutant: contains-anything)", () => {
    expect(factFound("Back up your key.", "Back up my key.")).toBe(false);
    expect(factFound("Back up your key.", "")).toBe(false);
    expect(factFound("", "x")).toBe(false);
  });
  it("normalise collapses white space and undoes the file's escapes", () => {
    expect(normalise("a\n  b\t&amp;  c \\'d\\'")).toBe("a b & c 'd'");
  });
  it("a fact that is not in the file is reported by the check above (the real file, one changed word)", () => {
    const body = read("install.sh") as string;
    expect(factFound(body, "BACK UP .env now. It holds the key that locks your saved social-account tokens.")).toBe(true);
    expect(factFound(body.replace("BACK UP .env now.", "Back up .env soon."), "BACK UP .env now. It holds the key that locks your saved social-account tokens.")).toBe(false);
  });
});
