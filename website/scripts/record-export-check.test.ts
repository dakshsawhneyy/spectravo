// Proves the report card's built-page check bites: the real page, rendered from a ledger, passes; each planted fault is reported.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkRecordPage } from "./lib/record-export-check.mjs";
import { recordPageHtml, type PageOver } from "./record-page-fixture";
import { floorStatus } from "../src/lib/record/gate.mjs";
import { BOXES, summarize } from "../src/lib/record/summary.mjs";
import { PLATFORMS } from "../src/lib/record/ledger-schema.mjs";
import { ledgerLine as L, ledgerOf } from "../src/lib/record/fixtures";
import bannedFile from "../src/lib/record/banned.json";
import type { RecordData } from "../src/lib/record/record-data";

const ORIGIN = "https://example.github.io";
const REPO = "https://github.com/dakshsawhneyy/spectravo/";
const LINK = "https://bsky.app/profile/a.bsky.social/post/3kaaa";

const data = (lines: ReturnType<typeof L>[], extra: Record<string, unknown> = {}): RecordData => ({ ledger: ledgerOf(lines, extra) as never, incidents: { entries: [] }, tags: { madeWhileTesting: [], removedByMe: [] }, checks: { checks: [] } });
const page = recordPageHtml;

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
function check(d: RecordData, over: PageOver = {}, opt: { homeLinks?: string; floorMet?: boolean; expectLedger?: RecordData; noPage?: boolean; pages?: Record<string, string> } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "record-export-"));
  dirs.push(dir);
  if (!opt.noPage) {
    fs.mkdirSync(path.join(dir, "report-card"), { recursive: true });
    fs.writeFileSync(path.join(dir, "report-card", "index.html"), page(d, over));
  }
  fs.writeFileSync(path.join(dir, "index.html"), `<html lang="en"><body><h1>Home</h1>${opt.homeLinks ?? ""}</body></html>`);
  for (const [name, html] of Object.entries(opt.pages ?? {})) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), html);
  }
  const ledger = (opt.expectLedger ?? d).ledger;
  return checkRecordPage(dir, {
    path: "/report-card/",
    basePath: "/spectravo",
    origin: ORIGIN,
    bannedPatterns: bannedFile.banned,
    forbiddenClaims: ["10 minutes", "X works"],
    avoidWords: ["OAuth", "daemon"],
    expected: summarize(ledger),
    checks: (opt.expectLedger ?? d).checks,
    floorMet: opt.floorMet ?? floorStatus(ledger).met,
    sentLinks: ledger.lines.filter((l) => l.link).map((l) => l.link as string),
    repoPrefix: REPO,
    boxIds: BOXES.map((b) => b.id),
    platformIds: PLATFORMS,
  }) as { errors: string[]; notes: string[] };
}
const FULL = () => data([L({ link: LINK }), L({ platform: "linkedin" }), L({ outcome: "waiting" }), L({ outcome: "missed", everMissed: true }), L({ outcome: "cancelled" })]);

describe("check:export on the report card page", () => {
  it("passes for a real page rendered from the empty ledger and from a full one", () => {
    expect(check(data([])).errors).toEqual([]);
    expect(check(FULL()).errors).toEqual([]);
  });
  it("reports a page that is missing", () => {
    expect(check(FULL(), {}, { noPage: true }).errors.join()).toMatch(/missing from the export/);
  });
});

describe("each planted fault is reported", () => {
  const plant = (name: string, run: () => string[], re: RegExp) => it(name, () => expect(run().join("\n")).toMatch(re));
  plant("a number typed into a box (the page says 9 sent, the ledger says 2)", () => check(FULL(), { mutate: (h) => h.replace(/(<li data-record-box="sent" data-n=")\d+(")/, "$19$2") }).errors, /the box "sent" shows 9, the ledger says 2/);
  plant("a total typed in", () => check(FULL(), { mutate: (h) => h.replace('data-record-total="5"', 'data-record-total="50"') }).errors, /says 50 platform posts, the ledger has 5/);
  plant("a platform row that does not match", () => check(FULL(), { mutate: (h) => h.replace(/(<tr data-record-platform="linkedin" data-n=")\d+(")/, "$17$2") }).errors, /linkedin shows 7 platform posts/);
  plant("a platform box cell that does not match", () => check(FULL(), { mutate: (h) => h.replace(/(<td data-record-box="sent" data-n=")(\d+)(")/, "$1999$3") }).errors, /bluesky box "sent" shows 999/);
  plant("a sum line that is not on the page", () => check(FULL(), { mutate: (h) => h.replace(/(data-record-sum[^>]*>)[^<]*/, "$1 nothing") }).errors, /the sum line .* is not on the page/);
  plant("a page built from an older ledger than the file", () => check(FULL(), {}, { expectLedger: data([L(), L(), L(), L(), L(), L(), L()]) }).errors, /the ledger has 7|says 5 platform posts/);
  plant("an empty ledger whose page forgot to say so", () => check(data([]), { mutate: (h) => h.split("No posts recorded yet.").join("Nothing here.") }).errors, /does not say "No posts recorded yet\."/);
  plant("a sample number on an empty record", () => check(data([]), { mutate: (h) => h.replace(/(<li data-record-box="sent" data-n=")0(")/, "$146$2").replace('data-record-total="0"', 'data-record-total="46"') }).errors, /says 46 platform posts, the ledger has 0|"sent" shows 46/);
  plant("a banned claim", () => check(FULL(), { bodyExtra: "<p>Spectravo never fails.</p>" }).errors, /never fail/);
  plant("a percentage", () => check(FULL(), { bodyExtra: "<p>99% of posts went out.</p>" }).errors, /any-percent|hundred-percent/);
  plant("a phrase the docs list says is not true today", () => check(FULL(), { bodyExtra: "<p>X works today.</p>" }).errors, /"X works", which is not true today/);
  plant("jargon", () => check(FULL(), { bodyExtra: "<p>Uses OAuth to connect.</p>" }).errors, /jargon "OAuth"/);
  plant("a link to a site that is not the repository or a sent post", () => check(FULL(), { bodyExtra: '<a href="https://example.com/x" rel="noopener noreferrer">x</a>' }).errors, /neither a file of Spectravo's repository nor a sent post/);
  plant("a link to a post that is not in the ledger", () => check(FULL(), { bodyExtra: '<a href="https://bsky.app/profile/b/post/zzz" rel="noopener noreferrer">x</a>' }).errors, /neither a file/);
  plant("an outside link with no noopener", () => check(FULL(), { bodyExtra: `<a href="${REPO}commit/abc">x</a>` }).errors, /no rel="noopener"/);
  plant("S-302 F6: a link that starts with the repository address and walks out of it with '..' (a browser opens another repository)", () => check(FULL(), { bodyExtra: `<a href="${REPO}../../someone-else/repo" rel="noopener noreferrer">x</a>` }).errors, /neither a file of Spectravo's repository nor a sent post/);
  plant("the same with the dots encoded", () => check(FULL(), { bodyExtra: `<a href="${REPO}%2e%2e/%2e%2e/someone-else/repo" rel="noopener noreferrer">x</a>` }).errors, /neither a file of Spectravo's repository nor a sent post/);
  plant("a ledger link missing from the page", () => check(FULL(), { mutate: (h) => h.split(LINK).join("https://bsky.app/profile/a.bsky.social/post/other") }).errors, /not on the page|neither a file/);
  plant("two H1", () => check(FULL(), { bodyExtra: "<h1>again</h1>" }).errors, /2 <h1>/);
  plant("a form", () => check(FULL(), { bodyExtra: '<form action="/x"></form>' }).errors, /<form>/);
  plant("an iframe", () => check(FULL(), { bodyExtra: '<iframe src="/x"></iframe>' }).errors, /<iframe>/);
  plant("an outside script", () => check(FULL(), { head: '<script src="https://cdn.example.com/a.js"></script>' }).errors, /external script/);
  plant("an image from another site", () => check(FULL(), { bodyExtra: '<img src="https://tracker.example.com/p.gif"/>' }).errors, /image from another site/);
  plant("no policy", () => check(FULL(), { csp: null }).errors, /no content-security-policy/);
  plant("a policy that allows any connection", () => check(FULL(), { csp: "form-action &#x27;none&#x27;" }).errors, /connect-src/);
  plant("a policy that allows forms", () => check(FULL(), { csp: "connect-src &#x27;self&#x27;; img-src &#x27;self&#x27;" }).errors, /form-action/);
  plant("a wrong canonical", () => check(FULL(), { canonical: "https://example.github.io/report-card/" }).errors, /canonical is/);
  plant("a short description", () => check(FULL(), { desc: "short" }).errors, /meta description is 5/);
  plant("a long title", () => check(FULL(), { title: "x".repeat(80) }).errors, /title> is 80/);
});

describe("R11: no link to the page below the floor", () => {
  const link = '<a href="/spectravo/report-card/">The record</a>';
  it("a link from the home page fails while the floor is not met", () => {
    expect(check(FULL(), {}, { homeLinks: link }).errors.join()).toMatch(/index\.html: links to the report card while the ledger is below the floor/);
    expect(check(FULL(), {}, { homeLinks: '<a href="/spectravo/report-card">x</a>' }).errors.join()).toMatch(/below the floor/);
    expect(check(FULL(), {}, { homeLinks: `<a href="${ORIGIN}/spectravo/report-card/#along-title">x</a>` }).errors.join()).toMatch(/below the floor/);
  });
  it("is fine without a link, and a link is fine once the floor is met", () => {
    expect(check(FULL()).errors).toEqual([]);
    expect(check(FULL(), {}, { homeLinks: link, floorMet: true }).errors).toEqual([]);
  });

  // S-309 N3: every way a browser can write the same address. Each href is resolved against the address of the page it sits on, then host and path are compared.
  const SHAPES: [string, string][] = [
    ["a relative path, `report-card/`", "report-card/"],
    ["a dot-relative path, `./report-card/`", "./report-card/"],
    ["the page's own address in http:// form", "http://example.github.io/spectravo/report-card/"],
    ["a protocol-relative address, `//host/...`", "//example.github.io/spectravo/report-card/"],
    ["a doubled slash in the path", "/spectravo//report-card/"],
    ["a doubled slash after the host", `${ORIGIN}/spectravo//report-card/`],
    ["a dot segment inside the path", "/spectravo/./report-card/"],
    ["a dot-dot segment that comes back", "/spectravo/docs/../report-card/"],
    ["the host in capitals", "https://EXAMPLE.github.io/spectravo/report-card/"],
    ["the explicit default port", "https://example.github.io:443/spectravo/report-card/"],
    ["a percent-encoded letter", "/spectravo/%72eport-card/"],
    ["the index.html file name", "report-card/index.html"],
    ["a backslash", "/spectravo\\report-card/"],
    ["no trailing slash and a query", "./report-card?x=1"],
  ];
  for (const [what, href] of SHAPES) {
    it(`N3: ${what} is a link to the report card (below the floor it fails)`, () => {
      expect(check(FULL(), {}, { homeLinks: `<a href="${href}">x</a>` }).errors.join(), href).toMatch(/index\.html: links to the report card while the ledger is below the floor/);
    });
  }
  it("N3: a relative link is resolved from the page it sits on: `../report-card/` from /spectravo/docs/ is the report card, `report-card/` from there is not", () => {
    const docs = (href: string) => check(FULL(), {}, { pages: { "docs/index.html": `<html lang="en"><body><a href="${href}">x</a></body></html>` } }).errors.join();
    expect(docs("../report-card/")).toMatch(/docs\/index\.html: links to the report card while the ledger is below the floor/);
    expect(docs("report-card/")).toBe("");
    expect(docs("../../report-card/")).toBe(""); // /report-card/ with no base path: some other address
  });
  it("N3: other addresses are not links to this page (another host, another path, another scheme, a name that only starts the same)", () => {
    for (const href of ["https://other.example/spectravo/report-card/", "//other.example/spectravo/report-card/", "/spectravo/report-cards/", "/spectravo/report-card-old/", "/report-card/", "/spectravo/docs/report-card/", "mailto:a@b.example", "javascript:void(0)", "http://", "https://", "#report-card", ""]) {
      expect(check(FULL(), {}, { homeLinks: `<a href="${href}">x</a>` }).errors, href).toEqual([]);
    }
  });
});

describe("S-307 F5: the numbers around the boxes are cross-checked with the data too (the 'along the way' numbers, the box notes, each double-post line)", () => {
  const look = { platform: "bluesky", date: "2026-12-20", method: "by_eye", windowFrom: "2026-12-01", windowTo: "2026-12-19", n: 2, result: "none_found", incident: null };
  const WITH_LOOK = () => ({ ...FULL(), checks: { checks: [look] } }) as RecordData;
  const plant = (name: string, run: () => string[], re: RegExp) => it(name, () => expect(run().join("\n")).toMatch(re));
  it("the real page, rendered from the data, passes (with and without a look)", () => {
    expect(check(FULL()).errors).toEqual([]);
    expect(check(WITH_LOOK()).errors).toEqual([]);
    expect(check(data([L({ outcome: "missed", everMissed: true }), L({ outcome: "missed", everMissed: true }), L({ outcome: "missed", everMissed: true, maybeLive: true })])).errors).toEqual([]);
  });
  plant("an 'along the way' number typed by hand", () => check(FULL(), { mutate: (h) => h.replace(/(data-along="had_failed_try">Had a failed try: )\d+/, "$199") }).errors, /along the way "had_failed_try" shows 99, the ledger says 0/);
  plant("an 'along the way' line missing", () => check(FULL(), { mutate: (h) => h.replace(/<li data-along="held">[\s\S]*?<\/li>/, "") }).errors, /no "along the way" line for "held"/);
  plant("the 'not sure' ending counts typed by hand (a 'still not sure' on a ledger with none)", () => check(data([L({ everUnsure: true, unsureEnding: "found_live" })]), { mutate: (h) => h.replace("1 found live", "1 still not sure") }).errors, /the not-sure endings show "still not sure" 1, the ledger says 0/);
  plant("W2: a box note with the wrong number (the 'N missed' under 'Did not go out' is not the Missed-with-a-look number)", () => check(data([L({ outcome: "missed", everMissed: true }), L({ outcome: "missed", everMissed: true }), L({ outcome: "missed", everMissed: true, maybeLive: true })]), { mutate: (h) => h.replace("0 refused, 2 missed", "0 refused, 1 missed") }).errors, /the note under the box "did_not_go_out" shows 0, 1, the ledger says 0, 2/);
  plant("a box note that is not on the page at all", () => check(data([L({ outcome: "missed", everMissed: true })]), { mutate: (h) => h.replace("0 refused, 1 missed", "") }).errors, /the note under the box "did_not_go_out" shows nothing, the ledger says 0, 1/);
  plant("a note under a box that has none", () => check(FULL(), { mutate: (h) => h.replace(/(<li data-record-box="waiting"[^>]*>[\s\S]*?<\/p>[\s\S]*?<\/p>)/, "$1<p>3 stuck</p>") }).errors, /the note under the box "waiting" shows 3, the ledger says nothing/);
  plant("W3: a double-post line that says 'none found in' the wrong number of posts (the look covered 2, the page says every post)", () => check(WITH_LOOK(), { mutate: (h) => h.replace("none found in 2,", "none found in 15,") }).errors, /double-post line for bluesky says none found in 15, the look says 2/);
  plant("a double-post line with the wrong date or window", () => check(WITH_LOOK(), { mutate: (h) => h.replace("looked at by me on 20 Dec 2026", "looked at by me on 22 Dec 2026") }).errors, /double-post line for bluesky does not say the look was on 20 Dec 2026/);
  plant("a double-post line with the wrong window", () => check(WITH_LOOK(), { mutate: (h) => h.replace("posts from 1 Dec 2026 to 19 Dec 2026", "posts from 1 Dec 2026 to 24 Dec 2026") }).errors, /double-post line for bluesky does not say the window 1 Dec 2026 to 19 Dec 2026/);
  plant("a look the data does not have ('none found' typed with no look in checks.json)", () => check(FULL(), { mutate: (h) => h.replace("Bluesky: not checked yet.", "Bluesky: none found in 2, looked at by me on 20 Dec 2026 (posts from 1 Dec 2026 to 19 Dec 2026).") }).errors, /double-post line for bluesky says a look was made, the data has none/);
  plant("W4: a sent post's link that the ledger has but the page does not show", () => check(FULL(), { mutate: (h) => h.replace(/<a class="link" href="https:\/\/bsky\.app[^>]*>Open the post<\/a>/g, "none") }).errors, /the ledger's link to a sent post is not on the page/);
});
