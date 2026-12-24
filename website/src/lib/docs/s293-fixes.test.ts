// S-293: the fixes for what the Skeptic found when he merged this branch into main (S-288 N1-N3 and the Infos). One describe per finding.
// Each test names the finding it guards; the one-line mutant that proves it can fail is in work/builder/s293-report.md.
import { describe, expect, it } from "vitest";
import { APP_FACTS, fact } from "./app-facts";
import { DOCS } from "./content";
import { factFound } from "./facts-check";
import { plainText } from "./inline";
import { readRepoFile } from "./repo-source";
import { pageStrings } from "./text";

const lines = (slug: keyof typeof DOCS) => pageStrings(DOCS[slug]).map(plainText);
const text = (slug: keyof typeof DOCS) => lines(slug).join("\n").replace(/\s+/g, " ");
const must = (file: string) => {
  const body = readRepoFile(file);
  if (body === null) throw new Error(`${file} is not in the repository`);
  return body;
};

describe("S-288 N1: after main is merged, the words and files the pages name are today's (the merged tree, not an older copy)", () => {
  it("the 'override' meaning the where-to-run page quotes from the project's notes is in docs/connect-linkedin.md today", () => {
    const m = /in the project's own notes it means "([^"]+)"/.exec(text("where-to-run"));
    expect(m, "the page quotes what M5_ALLOW_NON_LOOPBACK means in the notes").not.toBeNull();
    expect(factFound(must("docs/connect-linkedin.md"), m![1]), `the notes do not say: ${m![1]}`).toBe(true);
    // the words main replaced in 6ee1d9e must be gone from every page
    for (const slug of Object.keys(DOCS) as (keyof typeof DOCS)[]) expect(text(slug), slug).not.toMatch(/unprotected login/i);
  });

  it("the Missed / paused sentences are read from src/lib/status-words.ts, where the S-210 split put them (status.ts only re-exports)", () => {
    for (const id of ["status.pausedGrace", "missed.next"]) {
      const f = APP_FACTS.find((x) => x.id === id) as { file: string; text: string };
      expect(f.file, id).toBe("src/lib/status-words.ts");
      expect(factFound(must(f.file), f.text), `${id} is not in ${f.file}`).toBe(true);
      expect(factFound(must("src/lib/status.ts"), f.text), `${id} is still in status.ts: the facts file may be the wrong one again`).toBe(false);
    }
  });

  it("the page writes the override meaning from the fact list (not typed a second time)", () => {
    expect(text("where-to-run")).toContain(fact("doc.override"));
  });
});
