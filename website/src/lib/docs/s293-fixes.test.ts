// S-293: the fixes for what the Skeptic found when he merged this branch into main (S-288 N1-N3 and the Infos). One describe per finding.
// Each test names the finding it guards; the one-line mutant that proves it can fail is in work/builder/s293-report.md.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { APP_FACTS, DOCS_WRITTEN_AGAINST, fact } from "./app-facts";
import { DOCS } from "./content";
import { factFound } from "./facts-check";
import { plainText } from "./inline";
import { ROOT, readFromCommit, readRepoFile } from "./repo-source";
import { pageStrings } from "./text";

const lines = (slug: keyof typeof DOCS) => pageStrings(DOCS[slug]).map(plainText);
const everyLine = () => (Object.keys(DOCS) as (keyof typeof DOCS)[]).flatMap(lines);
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

describe("S-288 N1 (why it stayed hidden): the facts are read from the working tree, never from an older copy of the app", () => {
  it("the commit the footer names is in this checkout's history (or not in the clone at all), so no fact is read with `git show` at an older commit", () => {
    expect(readFromCommit, `the commit ${DOCS_WRITTEN_AGAINST.commit} is in the clone but is not below HEAD: merge main into this branch, or the facts check a tree that will never ship`).toBe(false);
  });

  it("readRepoFile gives exactly the bytes of the file on disk (not vacuous: a real file with real text)", () => {
    const onDisk = fs.readFileSync(path.join(ROOT, "src/lib/status-words.ts"), "utf8");
    expect(onDisk.length).toBeGreaterThan(1000);
    expect(readRepoFile("src/lib/status-words.ts")).toBe(onDisk);
  });

  it("the website README names the same commit as the footer (it said 11e4c18 after the footer moved on)", () => {
    const readme = fs.readFileSync(path.join(ROOT, "website/README.md"), "utf8");
    expect(readme).toContain(`main ${DOCS_WRITTEN_AGAINST.commit}`);
  });
});

describe("S-288 N2: the where-to-run page does not say the home page has a sentence only Settings has", () => {
  const t = () => text("where-to-run");
  const alertsOff = () => (APP_FACTS.find((f) => f.id === "alerts.off") as { file: string; text: string });
  const home = () => (APP_FACTS.find((f) => f.id === "alerts.home") as { file: string; text: string } | undefined);

  it("premise, read from the app: 'Alerts are off.' is in Settings (settings-view.ts) and not on the home page (page.tsx)", () => {
    expect(alertsOff().file).toBe("src/lib/settings-view.ts");
    expect(factFound(must("src/lib/settings-view.ts"), alertsOff().text)).toBe(true);
    expect(factFound(must("src/app/page.tsx"), alertsOff().text)).toBe(false);
    expect(factFound(must("src/app/page.tsx"), "Alerts are off.")).toBe(false);
  });

  it("the box that quotes 'Alerts are off ...' is captioned as Settings, and no sentence says the home page shows it", () => {
    const b = DOCS["where-to-run"].blocks.find((x) => x.t === "app" && x.fact === "alerts.off");
    expect(b, "the app box for alerts.off").toBeDefined();
    expect((b as { caption: string }).caption).toMatch(/^Settings says/);
    expect(t()).not.toMatch(/home page and in Settings/i);
  });

  it("what the home page does say is quoted from src/app/page.tsx (a fact of its own), in the sentence that names the home page", () => {
    expect(home(), "a fact alerts.home").toBeDefined();
    expect(home()!.file).toBe("src/app/page.tsx");
    expect(factFound(must("src/app/page.tsx"), home()!.text)).toBe(true);
    // the Settings box also holds these words (as its second sentence), so look at the lines that are not that box
    const s = DOCS["where-to-run"].blocks.flatMap((b) => (b.t === "app" ? [] : pageStrings({ lead: "x", blocks: [b] }))).map(plainText).filter((l) => l.includes(home()!.text));
    expect(s.length, "a paragraph quotes the home page's sentence").toBe(1);
    expect(s[0]).toMatch(/home page/i);
  });
});

describe("S-288 N3: the 15 minutes count from the time the post is waiting for, which is the retry time after a failed try", () => {
  const grace = Number(/DEFAULT_MISSED_GRACE_MINUTES = (\d+);/.exec(must("src/lib/schedule-policy.ts"))?.[1]);
  const clause = "a post that failed once and is waiting to try again counts from that new try's time";

  it("premise, read from the app: the due time is retry_at when a retry waits, else scheduled_at, and the sweeper judges the grace from it", () => {
    const sp = must("src/lib/schedule-policy.ts");
    expect(factFound(sp, fact("due.retry"))).toBe(true);
    expect(factFound(sp, fact("due.sql"))).toBe(true);
    expect(factFound(sp, "missedSql")).toBe(true);
    expect(grace).toBeGreaterThan(0);
  });

  it("the page that states the rule for every post also says the retry case, in the same paragraph", () => {
    const p = lines("where-to-run").find((l) => l.includes(`more than ${grace} minutes past its time is marked Missed and is not sent late`));
    expect(p, "the paragraph with the rule").toBeDefined();
    expect(p, "the retry case").toContain(clause);
  });

  it("every line on any page that says a post past its time is marked Missed and not sent late also says the retry case", () => {
    for (const l of everyLine()) {
      if (/is marked Missed and is not sent late/.test(l)) expect(l, l.slice(0, 60)).toContain(clause);
    }
  });
});

describe("S-288 I1: what the installer moves in APP_BASE_URL is exactly its own old defaults, and 'blocked until you do' names both steps", () => {
  const item = () => lines("where-to-run").find((l) => l.startsWith("An older install"));

  it("premise, read from install.sh: the old defaults it rewrites are localhost on 3000 (with or without a slash), 127.0.0.1:3000/, localhost on the port, and both forms on the previous port", () => {
    const sh = must("install.sh");
    expect(factFound(sh, fact("sh.oldDefaults"))).toBe(true);
    expect(factFound(sh, fact("sh.prevPort"))).toBe(true);
    expect(factFound(sh, fact("sh.baseKept"))).toBe(true);
  });

  it("the page says the installer moves `http://localhost:3000` and the address of the port the install used before, not only 'localhost on your port'", () => {
    expect(item(), "the older-install item").toBeDefined();
    expect(item()).toContain("http://localhost:3000");
    expect(item()).toMatch(/port the install used before/);
    expect(item()).not.toContain("other than localhost or 127.0.0.1 on your port");
  });

  it("an address the person wrote is still said to be kept as it is (S-277 L3)", () => {
    expect(item()).toContain("An address you wrote yourself is kept as it is");
  });

  it("'Connect stays blocked until you do' says what 'do' is: add the address in LinkedIn AND tell Spectravo, with the app's own button (read from the Connect page)", () => {
    const connectPage = must("src/app/connect/[platform]/page.tsx");
    expect(factFound(connectPage, fact("connect.updatedButton"))).toBe(true);
    expect(item(), "the older-install item").toBeDefined();
    expect(item()).toMatch(/tell Spectravo/);
    expect(item()).toContain("I updated it in");
    expect(item()).toMatch(/Connect stays blocked until you do both/);
  });
});
