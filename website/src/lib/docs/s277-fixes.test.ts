// S-287: the fixes for what the Skeptic found in the docs pages (S-277 F1-F3, L1-L5, Infos). One describe per finding.
// Each test names the finding it guards; the mutant that proves it can fail is in work/builder/s287-report.md.
import { describe, expect, it } from "vitest";
import { fact } from "./app-facts";
import { DOCS } from "./content";
import { plainText } from "./inline";
import { pageStrings } from "./text";

const lines = (slug: keyof typeof DOCS) => pageStrings(DOCS[slug]).map(plainText);
const text = (slug: keyof typeof DOCS) => lines(slug).join("\n");
const everyLine = () => (Object.keys(DOCS) as (keyof typeof DOCS)[]).flatMap(lines);

describe("S-277 F1: the second-copy command works as written, in the folder where a new person types it", () => {
  const oneLine = fact("readme.oneLine");
  const second = oneLine.replace(/\| sh$/, "| COMPOSE_PROJECT_NAME=spectravo2 SPECTRAVO_PORT=3001 sh");

  it("the page shows the one-line install with the name and port in front of `sh` (the form that was run for real from an empty folder)", () => {
    expect(second).not.toBe(oneLine); // the replace really changed something
    expect(second).toMatch(/^curl -fsSL https:\/\/\S+\/install\.sh \| COMPOSE_PROJECT_NAME=spectravo2 SPECTRAVO_PORT=3001 sh$/);
    expect(lines("install")).toContain(second);
  });

  it("no page tells anyone to type `... sh install.sh` with a project name: a new folder has no install.sh", () => {
    const bare = everyLine().filter((l) => /COMPOSE_PROJECT_NAME=\S+/.test(l) && /\bsh install\.sh\b/.test(l));
    expect(bare).toEqual([]);
  });

  it("the new folder is made first (in the home folder, not inside the first copy), and the installer's own sentence says why", () => {
    const l = lines("install");
    const mk = l.findIndex((x) => /^cd ~ && mkdir spectravo2 && cd spectravo2$/.test(x));
    expect(mk, "the mkdir line").toBeGreaterThanOrEqual(0);
    expect(l.indexOf(second), "the command comes after the mkdir line").toBeGreaterThan(mk);
    expect(text("install")).toContain(fact("sh.secondFolder"));
  });

  it("says where the second copy's files end up, so its docker compose commands are run in the right folder", () => {
    expect(text("install")).toContain("spectravo2/spectravo");
  });
});
