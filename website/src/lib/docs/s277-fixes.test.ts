// S-287: the fixes for what the Skeptic found in the docs pages (S-277 F1-F3, L1-L5, Infos). One describe per finding.
// Each test names the finding it guards; the mutant that proves it can fail is in work/builder/s287-report.md.
import { describe, expect, it } from "vitest";
import { APP_FACTS, fact } from "./app-facts";
import { DOCS } from "./content";
import { linksIn, plainText } from "./inline";
import notTrue from "./not-true-yet.json";
import { readRepoFile } from "./repo-source";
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

describe("S-277 L1: the install time on the page is the range of every timed run on the test PC, not the README's two numbers", () => {
  // every install ever timed on the test PC (20 cores): README's runs, and the two later ones that were longer than the README said
  const RUNS = [
    { seconds: 19, where: "README, base images downloaded" },
    { seconds: 65, where: "README, base images downloaded" },
    { seconds: 118, where: "README, built from nothing" },
    { seconds: 144, where: "S-277 Skeptic run1, base image and npm layer cached" },
    { seconds: 74, where: "S-287 second-copy run, base image cached" },
  ];
  const howLong = () => {
    const l = lines("install").find((x) => x.startsWith("How long?"));
    expect(l, "the 'How long?' paragraph").toBeDefined();
    return l as string;
  };

  it("names the shortest and the longest timed run, and no second that was not timed", () => {
    const secs = RUNS.map((r) => r.seconds);
    const [lo, hi] = [Math.min(...secs), Math.max(...secs)];
    expect(howLong()).toContain(`between ${lo} and ${hi} seconds`);
    const named = [...howLong().matchAll(/(\d+) seconds/g)].map((m) => Number(m[1]));
    expect(named.length).toBeGreaterThan(0);
    for (const n of named) expect(secs, `${n} seconds is not a timed run`).toContain(n);
  });

  it("does not repeat the README's too-short range, and still says to plan for a few minutes", () => {
    expect(text("install")).not.toContain("19 to 65 seconds");
    expect(text("install")).toContain("Plan for a few minutes");
    expect(howLong()).toContain("no slower computer was timed");
  });

  it("the README's own two numbers are among the runs (so the list above is the README's plus the later runs)", () => {
    expect(fact("readme.timing")).toContain("19 to 65 seconds");
    expect(fact("readme.timing")).toContain("118 seconds");
  });
});

describe("S-277 I1: the LinkedIn 'not yet walked' label is checked against the app's SOURCE (the template that builds it), not only a test file", () => {
  it("the source template, filled in for LinkedIn, gives the words the page quotes", () => {
    const tpl = fact("li.walkedTemplate");
    expect(tpl).toContain("not yet walked");
    const label = tpl
      .replace(/\$\{name === "LinkedIn" \? "( and reports)" : ""\}/, "$1")
      .replace(/\$\{name\}/g, "LinkedIn")
      .replace(/^`|`$/g, "");
    expect(label, "the template did not reduce to plain words").not.toContain("${");
    expect(label).toContain(fact("li.walkedLabel"));
    expect(text("connect-linkedin")).toContain(fact("li.walkedLabel"));
  });

  it("the template fact reads src/wizard/wizard-model.ts, not a test file", () => {
    const f = APP_FACTS.find((x) => x.id === "li.walkedTemplate");
    expect(f && f.file).toBe("src/wizard/wizard-model.ts");
  });
});

describe("S-277 I4: the three SSH lines are shown by the Connect page only when it blocks Connect for a public address, and the page says so", () => {
  it("says 'When Spectravo blocks Connect because the address is a public one ...' before the three lines, not that the Connect page always shows them", () => {
    const l = lines("where-to-run");
    const at = l.findIndex((x) => x.includes("these three lines"));
    expect(at, "the sentence before the three lines").toBeGreaterThanOrEqual(0);
    expect(l[at]).toContain("When Spectravo blocks Connect because the address is a public one");
    expect(text("where-to-run")).not.toContain("Spectravo's own Connect page shows these three lines");
  });

  it("is what the app does: the three lines are inside the non_loopback block of the Connect page", () => {
    const src = readRepoFile("src/app/connect/[platform]/page.tsx") ?? "";
    expect(src).toMatch(/block\.code === "non_loopback" \? \([\s\S]{0,200}SSH_TUNNEL_LINES/);
  });
});

describe("S-277 L3: running the installer again on an older install moves APP_BASE_URL from localhost to 127.0.0.1, and the page says so", () => {
  const t = () => text("where-to-run").replace(/\s+/g, " ");

  it("every place that says 'nothing changes by itself' also says what running the installer again does", () => {
    const hits = everyLine().filter((l) => /nothing changes by itself/i.test(l));
    expect(hits.length, "the sentence is still there (not vacuous)").toBeGreaterThan(0);
    for (const l of hits) expect(l, l.slice(0, 60)).toContain("If you run the installer again");
  });

  it("says it changes to 127.0.0.1, quotes the installer's own 'sign in once more' sentence, and says to add the new address in LinkedIn", () => {
    expect(t()).toContain("changes that line to http://127.0.0.1:<port>");
    expect(t()).toContain(fact("sh.signInOnce"));
    expect(t()).toContain("add the new address to LinkedIn's list");
  });

  it("says an address the person wrote themselves is kept (the installer's own 'keeping it' line)", () => {
    expect(fact("sh.baseKept")).toContain("keeping it");
    expect(t()).toContain("is kept as it is");
  });

  it("every place that says the installer is safe to run again also says it moves APP_BASE_URL on an older install", () => {
    const hits = everyLine().filter((l) => /installer (twice in the same folder )?is safe/i.test(l));
    expect(hits.length, "both places are found (not vacuous)").toBeGreaterThanOrEqual(2);
    for (const l of hits) expect(l, l.slice(0, 60)).toContain("moves APP_BASE_URL to 127.0.0.1");
  });
});

describe("S-277 L2: the installer table has the words a WSL user really sees, and each row sends you to the right step", () => {
  const stepsUnder = (id: string) => {
    const b = DOCS.install.blocks;
    const at = b.findIndex((x) => x.t === "h2" && x.id === id);
    const s = b.slice(at + 1).find((x) => x.t === "steps");
    return s && s.t === "steps" ? s.items.map(plainText) : [];
  };
  const stepOf = (id: string, re: RegExp) => stepsUnder(id).findIndex((x) => re.test(x)) + 1;
  const installerRows = () => {
    const tb = DOCS.troubleshooting.blocks.find((b) => b.t === "table" && b.head[0] === "You see");
    return tb && tb.t === "table" ? tb.rows.map((r) => r.map(plainText)) : [];
  };

  it("the step numbers are looked up on the Install page, not typed twice (not vacuous: all three exist)", () => {
    expect(stepOf("windows", /Get Docker inside Ubuntu/)).toBeGreaterThan(0);
    expect(stepOf("macos", /Docker Desktop for Mac/)).toBeGreaterThan(0);
    expect(stepOf("linux", /Docker Engine and the Compose plugin/)).toBeGreaterThan(0);
  });

  it("has a row for 'Docker is not available inside WSL' (the sentence install.sh prints in Ubuntu on Windows)", () => {
    expect(fact("install.noWslDocker")).toBe("Docker is not available inside WSL (no 'docker' command found).");
    expect(installerRows().map((r) => r[0])).toContain(fact("install.noWslDocker"));
  });

  it("the WSL row says step 2 under Windows 11, and the plain 'not installed' row says the macOS and Linux steps (it is step 1 there, not step 2)", () => {
    const rows = installerRows();
    const wsl = rows.find((r) => r[0] === fact("install.noWslDocker"));
    const plain = rows.find((r) => r[0] === fact("install.noDocker"));
    expect(wsl?.[1]).toContain(`step ${stepOf("windows", /Get Docker inside Ubuntu/)} under Windows 11`);
    expect(plain?.[1]).toContain(`step ${stepOf("macos", /Docker Desktop for Mac/)} under macOS`);
    expect(plain?.[1]).toContain(`step ${stepOf("linux", /Docker Engine and the Compose plugin/)} under Linux`);
    expect(plain?.[1]).not.toContain("step 2 of your computer");
  });
});

describe("S-277 F2: what the app really does with paused LinkedIn posts after a reconnect (up to 15 minutes late goes out; it is not 'never sent late')", () => {
  const grace = Number(/DEFAULT_MISSED_GRACE_MINUTES = (\d+);/.exec(readRepoFile("src/lib/schedule-policy.ts") ?? "")?.[1]);

  it("the grace is read from the app's own source, not typed twice (not vacuous: it is a number)", () => {
    expect(grace).toBeGreaterThan(0);
    expect(Number.isInteger(grace)).toBe(true);
  });

  it("'never sent late' is on the list of phrases no docs page may say, and no page says it", () => {
    expect(notTrue.claims.map((c) => c.phrase)).toContain("never sent late");
    expect(everyLine().filter((l) => /never sent late/i.test(l))).toEqual([]);
  });

  it("the LinkedIn page and the troubleshooting page both say the real rule", () => {
    for (const slug of ["connect-linkedin", "troubleshooting"] as const) {
      const t = text(slug).replace(/\s+/g, " ");
      expect(t, `${slug}: up to ${grace} minutes past its time goes out right away`).toContain(`up to ${grace} minutes past its time goes out right away`);
      expect(t, `${slug}: more than ${grace} minutes past becomes Missed`).toContain(`more than ${grace} minutes past its time becomes Missed`);
      expect(t, `${slug}: not yet due goes at its time`).toContain("has not come yet goes out at its time");
    }
  });

  it("the LinkedIn page shows the app's own sentence from a paused post", () => {
    expect(text("connect-linkedin")).toContain(`If it is more than ${grace} minutes past its time by then, it becomes Missed instead`);
  });

  it("the rule is in the app's code: facts exist for the grace default, the resume rule and main's own test of it", () => {
    for (const id of ["grace.default", "resume.rule", "resume.test"]) expect(fact(id).length, id).toBeGreaterThan(20);
    expect(fact("grace.default")).toContain(`default ${grace}`);
  });
});

describe("S-277 F3: on a default install nothing tells you about a Missed post, and the page says how to turn an alert on (the app's own words)", () => {
  const grace = Number(/DEFAULT_MISSED_GRACE_MINUTES = (\d+);/.exec(readRepoFile("src/lib/schedule-policy.ts") ?? "")?.[1]);
  const t = () => text("where-to-run").replace(/\s+/g, " ");

  it("no sentence promises 'You are told' (it is only true once an alert is set up)", () => {
    expect(everyLine().filter((l) => /you are told/i.test(l))).toEqual([]);
  });

  it("quotes the app's own 'Nothing will tell you' sentence and its own 'how to turn them on' sentence", () => {
    expect(fact("alerts.off")).toContain("Nothing will tell you when a scheduled post goes out or fails.");
    expect(fact("alerts.turnOn")).toContain("NTFY_TOPIC");
    expect(fact("alerts.turnOn")).toContain("DISCORD_WEBHOOK_URL");
    expect(t()).toContain(fact("alerts.off"));
    expect(t()).toContain(fact("alerts.turnOn"));
  });

  it("says what the person does with a Missed post, in the app's words, and that a message needs Spectravo to be running", () => {
    expect(t()).toContain(fact("missed.next"));
    expect(t()).toContain("A message can only be sent while Spectravo is running");
    expect(fact("readme.workerDown")).toContain("nothing can alert you");
  });

  it("says what happens at each point of the sleep: up to the grace it still goes out late, after it, Missed", () => {
    expect(t()).toContain(`up to ${grace} minutes past its time still goes out, late`);
    expect(t()).toContain(`more than ${grace} minutes past its time is marked Missed and is not sent late`);
  });

  it("links to the README for the steps (a file that exists in the repository)", () => {
    const links = pageStrings(DOCS["where-to-run"]).flatMap(linksIn);
    expect(links).toContain("repo:README.md");
  });
});
