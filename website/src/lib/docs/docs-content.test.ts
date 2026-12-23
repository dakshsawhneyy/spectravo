// The docs pages (S-276) are data, so every sentence a visitor reads can be checked here, before any HTML exists:
// quotes are the app's, links go only where allowed, no jargon, nothing not true today, and each page says what it must say.
import { describe, expect, it } from "vitest";
import forbiddenToolClaims from "../tools/not-true-yet.json";
import { AVAILABILITY_LABEL, PLATFORMS } from "../site";
import { APP_FACTS, fact } from "./app-facts";
import { DOCS, DOCS_FRONT } from "./content";
import { factFound, normalise } from "./facts-check";
import { linksIn, parseInline, plainText } from "./inline";
import { VERIFIED_LINKS, badLinks, linkKind, repoPathOf } from "./links";
import { DOCS_HOME, DOC_PAGES, SITE_PATHS } from "./pages";
import avoid from "./plain-words.json";
import notTrue from "./not-true-yet.json";
import { readRepoFile } from "./repo-source";
import { pageStrings } from "./text";
import { FAQ_HOSTED } from "./faq-hosted";

const PAGES = Object.values(DOCS);
const ALL = [...PAGES.map((p) => ({ name: p.slug, strings: pageStrings(p) })), { name: "docs-front", strings: pageStrings({ h1: DOCS_HOME.h1, ...DOCS_FRONT }) }];
const everyString = ALL.flatMap((p) => p.strings);
const visible = (s: string) => plainText(s).toLowerCase().replace(/\s+/g, " ");
const text = (slug: keyof typeof DOCS) => pageStrings(DOCS[slug]).map(plainText).join("\n");

describe("the inline format", () => {
  it("splits code, bold and links, and leaves a lone mark as text", () => {
    expect(parseInline("a `b` **c** [d](/docs/x/) e")).toEqual([
      { kind: "text", text: "a " },
      { kind: "code", text: "b" },
      { kind: "text", text: " " },
      { kind: "strong", text: "c" },
      { kind: "text", text: " " },
      { kind: "link", text: "d", href: "/docs/x/" },
      { kind: "text", text: " e" },
    ]);
    expect(plainText("a `b` **c** [d](/x/)")).toBe("a b c d");
    expect(parseInline("2 * 3 and a [b] and a ` tick")).toEqual([{ kind: "text", text: "2 * 3 and a [b] and a ` tick" }]);
    expect(linksIn("[a](/docs/x/) and [b](https://example.org/)")).toEqual(["/docs/x/", "https://example.org/"]);
  });
});

describe("the six pages and the front page are all there", () => {
  it("the list, the content and the paths agree; titles, descriptions and one H1 are in range", () => {
    expect(DOC_PAGES.map((p) => p.slug).sort()).toEqual(Object.keys(DOCS).sort());
    expect(DOC_PAGES.map((p) => p.slug)).toEqual(["install", "where-to-run", "connect-bluesky", "connect-linkedin", "connect-x", "troubleshooting"]);
    const paths = [DOCS_HOME.path, ...DOC_PAGES.map((p) => p.path)];
    expect(new Set(paths).size).toBe(paths.length);
    for (const p of [DOCS_HOME, ...DOC_PAGES]) {
      expect(p.path, p.title).toMatch(/^\/docs\/([a-z-]+\/)?$/);
      expect(p.title.length, `${p.title} (${p.title.length})`).toBeLessThanOrEqual(70);
      expect(p.description.length, p.description).toBeGreaterThanOrEqual(50);
      expect(p.description.length, p.description).toBeLessThanOrEqual(170);
    }
    for (const p of PAGES) {
      expect(p.lead.length).toBeGreaterThan(40);
      const ids = p.blocks.filter((b) => b.t === "h2").map((b) => (b as { id: string }).id);
      expect(new Set(ids).size, `${p.slug} heading ids`).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(/^[a-z0-9-]+$/);
    }
  });
});

describe("everything the pages quote from the app is the app's own sentence", () => {
  it("every quoted sentence (inside straight double quotes, 12 or more characters) is in a fact, and every app block names a real fact", () => {
    const facts = APP_FACTS.flatMap((f) => ("text" in f ? [normalise(f.text.replace(/\$\{\w+\}/g, "").replace(/\s+/g, " "))] : []));
    const loose: string[] = [];
    for (const s of everyString) {
      for (const m of plainText(s).matchAll(/"([^"]{12,})"/g)) {
        const q = normalise(m[1].replace(/\s*\.\.\.$/, "").replace(/\.$/, ""));
        if (!facts.some((f) => f.includes(q) || normalise(f.replace(/\.$/, "")).includes(q))) loose.push(q);
      }
    }
    expect(loose, "quoted words that no app fact contains").toEqual([]);
    // the same rule for the four sentences the docs quote from outside the repository's code: they are in no fact list on purpose, so none may be quoted
  });

  it("the app blocks are the pages' own quotes: each one's fact exists and its ${name} is filled", () => {
    let n = 0;
    for (const p of PAGES) for (const b of p.blocks) if (b.t === "app") {
      n++;
      expect(() => pageStrings({ lead: "x", blocks: [b] })).not.toThrow();
      expect(pageStrings({ lead: "x", blocks: [b] }).join(" ")).not.toContain("${");
    }
    expect(n).toBeGreaterThanOrEqual(15);
  });

  it("a fact written into a page by a template (the table rows, the steps) is really in the page text", () => {
    for (const id of ["bs.badCredentials", "bs.mainPassword", "bs.needsCode", "bs.rateLimited", "bs.unreachable"]) expect(text("connect-bluesky")).toContain(fact(id));
    for (const id of ["install.noDocker", "install.dockerStopped", "install.permission", "install.portBusy", "install.portWindows", "install.gitBash"]) expect(text("troubleshooting")).toContain(fact(id));
    for (const id of ["ssh.1", "ssh.2", "ssh.3"]) expect(text("where-to-run")).toContain(fact(id));
    for (const id of ["li.company", "li.companyUse", "li.verify", "li.products", "li.noMarketing", "li.redirectBox", "li.firstPost", "li.regenerate", "doc.noRemove"]) expect(text("connect-linkedin")).toContain(fact(id));
  });
});

describe("links go only where allowed", () => {
  it("every link is a docs page, a repository file that exists, or an address on the verified list", () => {
    expect(badLinks(everyString, SITE_PATHS)).toEqual([]);
    const missing = [...new Set(everyString.flatMap(linksIn).filter((h) => h.startsWith("repo:")).map(repoPathOf))].filter((f) => readRepoFile(f) === null);
    expect(missing, "repo: links to files that are not in the repository").toEqual([]);
  });

  it("the check is not vacuous: many links, every page linked from the front page, every verified address used", () => {
    const all = everyString.flatMap(linksIn);
    expect(all.length).toBeGreaterThan(20);
    const front = pageStrings({ ...DOCS_FRONT }).flatMap(linksIn);
    for (const p of DOC_PAGES) expect(front, p.path).toContain(p.path);
    for (const v of VERIFIED_LINKS) expect(all, v.url).toContain(v.url);
  });

  it("an address that is not allowed is reported (outside list, a path with .., a missing page, plain http, a bare word)", () => {
    expect(badLinks(["[x](https://example.org/)"], SITE_PATHS)).toEqual(["https://example.org/"]);
    expect(badLinks(["[x](http://www.linkedin.com/developers/)"], SITE_PATHS)).toHaveLength(1);
    expect(badLinks(["[x](repo:../secrets)"], SITE_PATHS)).toHaveLength(1);
    expect(badLinks(["[x](/docs/nope/)"], SITE_PATHS)).toHaveLength(1);
    expect(badLinks(["[x](docs/install/)"], SITE_PATHS)).toHaveLength(1);
    expect(linkKind("repo:docs/install.md", SITE_PATHS)).toBe("repo");
    expect(linkKind(VERIFIED_LINKS[0].url, SITE_PATHS)).toBe("outside");
  });

  it("the verified list itself: https only, real dates, phrases to look for, no repeats", () => {
    const urls = VERIFIED_LINKS.map((v) => v.url);
    expect(new Set(urls).size).toBe(urls.length);
    for (const v of VERIFIED_LINKS) {
      expect(v.url).toMatch(/^https:\/\//);
      expect(v.checkedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Date.parse(`${v.checkedOn}T00:00:00Z`)).toBeLessThanOrEqual(Date.now() + 86_400_000);
      expect(v.mustContain.length).toBeGreaterThan(0);
      expect(v.checkedBy.length).toBeGreaterThan(5);
    }
  });
});

describe("plain words, and nothing that is not true today", () => {
  it("the jargon list is not empty and the finder finds each word", () => {
    const found = (t: string) => avoid.avoid.filter((w) => new RegExp(`(^|[^\\p{L}\\p{N}])${w.replace(/\s+/g, "\\s+")}`, "iu").test(t));
    expect(avoid.avoid.length).toBeGreaterThan(8);
    for (const w of avoid.avoid) expect(found(`some ${w} here`)).toContain(w);
    // a web address is a thing to copy, not a word to read: its path may hold "oauth"
    for (const s of everyString) expect(found(plainText(s).replace(/https?:\/\/\S+/g, " ")), s.slice(0, 60)).toEqual([]);
  });

  it("no forbidden claim: the docs list and the tool pages' list (finder is not vacuous)", () => {
    const phrases = [...notTrue.claims.map((c) => c.phrase), ...forbiddenToolClaims.claims.map((c) => c.phrase)].map((p) => p.toLowerCase());
    expect(phrases.length).toBeGreaterThan(15);
    const hits = everyString.flatMap((s) => phrases.filter((p) => visible(s).includes(p)).map((p) => `"${p}" in: ${s.slice(0, 70)}`));
    expect(hits).toEqual([]);
    expect(phrases.some((p) => visible("Install in 10 minutes").includes(p))).toBe(true);
  });

  it("the install page's numbers are the README's numbers, and it does not promise a time", () => {
    const t = text("install");
    for (const n of ["19 to 65 seconds", "118 seconds"]) {
      expect(t).toContain(n);
      expect(fact("readme.timing")).toContain(n);
    }
    expect(t).toContain("Plan for a few minutes");
  });

  it("the front page's platform table is the site's own list", () => {
    const table = DOCS_FRONT.blocks.find((b) => b.t === "table") as { rows: string[][] };
    const wanted = PLATFORMS.filter((p) => ["bluesky", "linkedin", "x"].includes(p.id));
    expect(table.rows.map((r) => r[0])).toEqual(wanted.map((p) => p.name));
    wanted.forEach((p, i) => expect(table.rows[i][1].startsWith(AVAILABILITY_LABEL[p.state]), p.id).toBe(true));
    expect(table.rows[0][1]).toBe("Works today");
  });
});

describe("each page says what it was asked to say (and nothing false about X)", () => {
  it("install: every OS, the Untested label, WSL, the one command, back up .env", () => {
    const t = text("install");
    for (const w of ["Windows 11", "macOS", "Linux", "WSL2", "Untested", "Tested start to finish", "Not supported", "cd ~", fact("readme.oneLine"), "Back up .env", "docker compose down -v"]) expect(t, w).toContain(w);
    expect(t).not.toMatch(/macOS[^.]*\bworks\b/);
    expect(pageStrings(DOCS.install).filter((s) => /^==> \d\/5/.test(s)).length).toBe(5);
  });

  it("every ==> line of the install page is a step the installer prints", () => {
    const sh = readRepoFile("install.sh") as string;
    const md = readRepoFile("docs/install.md") as string;
    for (const s of pageStrings(DOCS.install).filter((x) => x.startsWith("==> "))) {
      const body = s.slice(4);
      expect(factFound(sh, body) || factFound(md, body), s).toBe(true);
    }
  });

  it("where to run: laptop, VPS, SSH tunnel, 127.0.0.1 versus localhost, APP_BASE_URL must match", () => {
    const t = text("where-to-run");
    for (const w of ["laptop", "SSH tunnel", "127.0.0.1", "localhost", "two different sites", "APP_BASE_URL", "must match", "docker compose up -d", fact("ssh.1")]) expect(t, w).toContain(w);
  });

  it("Bluesky: app password, not the main one, and where Bluesky makes it", () => {
    const t = text("connect-bluesky");
    for (const w of ["app password", "main password", "Settings > Privacy and security > App passwords", "Connect Bluesky"]) expect(t, w).toContain(w);
  });

  it("LinkedIn: Company Page, the two products, the exact redirect address, Client Secret, 60 days, in progress", () => {
    const t = text("connect-linkedin");
    for (const w of ["Company Page", "Share on LinkedIn", "Sign In with LinkedIn using OpenID Connect", "same host", "same port", "trailing slash", "Client Secret", "Replace keys", "about 60 days", "in progress", "Reconnect"]) expect(t, w).toContain(w);
    expect(t).not.toMatch(/\bX\b.*\bworks\b/);
  });

  it("X: not available, needs your own developer account and prepaid credits, and never claims it works", () => {
    const t = text("connect-x");
    for (const w of ["not available", "developer account", "prepaid credit", "Do not add a card or buy credits yet"]) expect(t, w).toContain(w);
    expect(DOCS["connect-x"].h1).toMatch(/not available yet/);
    expect(DOCS["connect-x"].lead).toMatch(/cannot post to X yet/);
    expect(t).not.toMatch(/X (is|are) (now )?(connected|working|supported)/i);
    expect(t).not.toMatch(/(press|click) Connect X\b/i);
  });

  it("troubleshooting: the five real failures, in the words people see", () => {
    const t = text("troubleshooting");
    for (const w of ["redirect_uri", "3100", "3000", "APP_BASE_URL is not set", "Open this page at", "wsl", "Ubuntu", "Git Bash", "about 60 days", "Bluesky rejected the saved login"]) expect(t, w).toContain(w);
  });
});

describe("the front page FAQ says: self-hosted only, hosted maybe later, no promise, no date", () => {
  it("says each part, and none of the words that would promise something", () => {
    const a = FAQ_HOSTED.a.toLowerCase();
    for (const w of ["self-hosted", "no hosted version", "may come later", "no promise", "no date"]) expect(a, w).toContain(w);
    for (const bad of ["will launch", "coming soon", "waitlist", "price", "sign up", "$"]) expect(a, bad).not.toContain(bad);
    expect(FAQ_HOSTED.q).toBe("Is there a hosted version?");
  });
});
