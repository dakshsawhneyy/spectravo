import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReportCardBody, ReportCardPage } from "~/components/record/report-card";
import { BANNED, RECORD_DATA, type RecordData } from "~/lib/record/record-data";
import { findBanned } from "~/lib/record/banned.mjs";
import { labelOf } from "~/lib/record/labels.mjs";
import { ledgerLine as L, ledgerOf } from "~/lib/record/fixtures";
import docsClaims from "~/lib/docs/not-true-yet.json";
import toolClaims from "~/lib/tools/not-true-yet.json";
import docsWords from "~/lib/docs/plain-words.json";
import toolWords from "~/lib/tools/plain-words.json";

const rd = (lines: any[], extra: Record<string, unknown> = {}, more: Partial<RecordData> = {}): RecordData => ({
  ledger: ledgerOf(lines, extra) as never,
  incidents: { entries: [] },
  tags: { madeWhileTesting: [], removedByMe: [] },
  checks: { checks: [] },
  ...more,
});
const html = (d: RecordData) => renderToStaticMarkup(<ReportCardBody data={d} />);
const visible = (h: string) => h.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]*>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const boxes = (h: string) => Object.fromEntries([...h.matchAll(/<li data-record-box="([a-z_]+)" data-n="(\d+)"/g)].map((m) => [m[1], Number(m[2])]));

/** A ledger with one post in every state, so every sentence of the page is drawn at least once. */
const FULL = () => {
  const lines = [
    L({ platform: "bluesky", day: "2026-12-03", link: "https://bsky.app/profile/a.bsky.social/post/3kaaa" }),
    L({ platform: "bluesky", day: "2026-12-04", tries: 2, path: ["refused", "ok"], everFailed: true, resentBy: "me", link: "https://bsky.app/profile/a.bsky.social/post/3kbbb" }),
    L({ platform: "bluesky", day: "2026-12-05", outcome: "missed", everMissed: true }),
    L({ platform: "bluesky", day: "2026-12-06", outcome: "missed", everMissed: true, maybeLive: true, path: ["absent_by_lookup"], tries: 1, everFailed: true, everUnsure: true, unsureEnding: "proven_absent" }),
    L({ platform: "linkedin", day: "2026-12-07", outcome: "not_posted_platform_said_so", everFailed: true, tries: 1, path: ["refused"] }),
    L({ platform: "linkedin", day: "2026-12-08", outcome: "not_seen_may_be_live", everFailed: true, lookedNotSeen: true, everUnsure: true, unsureEnding: "settled_by_me", tries: 1, path: ["looked_not_seen"] }),
    L({ platform: "linkedin", day: "2026-12-09", outcome: "unsure_now", everUnsure: true, unsureEnding: "still_unsure", tries: 1, path: ["unsure"] }),
    L({ platform: "linkedin", day: "2026-12-10", outcome: "waiting", tries: 0, path: [] }),
    L({ platform: "linkedin", day: "2026-12-11", outcome: "cancelled", maybeLive: true, tries: 0, path: [] }),
    L({ platform: "linkedin", day: "2026-12-12", outcome: "sent_confirmed_by_me", everUnsure: true, unsureEnding: "settled_by_me" }),
    L({ platform: "bluesky", day: "2026-12-13", outcome: "removed_by_me" }),
  ];
  return rd(lines);
};

describe("the empty state: honest zeros, never a sample number (R3)", () => {
  const h = html(rd([]));
  const text = visible(h);
  it("says 'no posts recorded yet', shows all six boxes as 0 and a total of 0", () => {
    expect(text).toContain("No posts recorded yet.");
    expect(text).toContain("Not updated yet: no export has been run.");
    expect(boxes(h)).toEqual({ sent: 0, did_not_go_out: 0, not_seen_may_be_live: 0, not_sure_now: 0, waiting: 0, cancelled: 0 });
    expect(h).toContain('data-record-total="0"');
    expect(h).toContain("data-record-empty"); // the plain sentence above the boxes, not only the table's own "No posts"
    expect(html(FULL())).not.toContain("data-record-empty");
    expect(text).toContain("0 + 0 + 0 + 0 + 0 + 0 = 0");
  });
  it("holds no number other than 0 anywhere a visitor reads", () => {
    expect([...text.matchAll(/\d+/g)].map((m) => m[0]).filter((d) => d !== "0")).toEqual([]);
  });
  it("says 'No posts yet' per platform, 'not checked yet' for double posts, and 'No incident entries yet'", () => {
    expect(h).toContain("data-record-no-incidents");
    for (const p of ["bluesky", "linkedin", "x"]) expect(h).toMatch(new RegExp(`data-record-platform="${p}" data-n="0"[^>]*>(?:(?!</tr>)[\\s\\S])*No posts yet`));
    expect(text).toContain("Bluesky: not checked yet.");
    expect(text).not.toMatch(/none found/);
    expect(text).toContain("No posts recorded yet, so there are no marks.");
  });
  it("the committed data renders as this empty state until a real export has been run", () => {
    expect(visible(html(RECORD_DATA))).toContain("No posts recorded yet.");
    expect(boxes(html(RECORD_DATA)).sent).toBe(0);
  });
});

describe("R1: every number comes from the ledger", () => {
  it("different ledgers give different boxes, totals, sums, platform rows and 'along the way' numbers", () => {
    const a = html(rd([L(), L(), L({ outcome: "waiting" })]));
    const b = html(rd([L(), L({ platform: "linkedin" }), L({ outcome: "cancelled" }), L({ outcome: "missed", everMissed: true })]));
    expect(boxes(a)).toMatchObject({ sent: 2, waiting: 1, cancelled: 0 });
    expect(boxes(b)).toMatchObject({ sent: 2, waiting: 0, cancelled: 1, did_not_go_out: 1 });
    expect(visible(a)).toContain("2 + 0 + 0 + 0 + 1 + 0 = 3");
    expect(visible(b)).toContain("2 + 1 + 0 + 0 + 0 + 1 = 4");
    expect(a).toContain('data-record-total="3"');
    expect(b).toContain('data-record-total="4"');
    expect(visible(a)).toContain("Where my 3 platform posts stand now");
    expect(visible(b)).toContain("Where my 4 platform posts stand now");
    expect(a).toMatch(/data-record-platform="linkedin" data-n="0"/);
    expect(b).toMatch(/data-record-platform="linkedin" data-n="1"/);
    expect(a).toContain('data-along="missed">Missed at some point: at least 0');
    expect(b).toContain('data-along="missed">Missed at some point: at least 1');
  });
  it("the page's sum line is the real sum, and the box numbers add up to the total on a full ledger", () => {
    const h = html(FULL());
    const b = boxes(h);
    expect(Object.values(b).reduce((x, y) => x + y, 0)).toBe(11);
    expect(visible(h)).toContain(`${b.sent} + ${b.did_not_go_out} + ${b.not_seen_may_be_live} + ${b.not_sure_now} + ${b.waiting} + ${b.cancelled} = 11`);
    expect(b).toEqual({ sent: 4, did_not_go_out: 2, not_seen_may_be_live: 2, not_sure_now: 1, waiting: 1, cancelled: 1 });
  });
  it("per-platform rows add up too (rows' own boxes sum to the row's N)", () => {
    const h = html(FULL());
    for (const m of h.matchAll(/<tr data-record-platform="([a-z]+)" data-n="(\d+)"[\s\S]*?<\/tr>/g)) {
      const cells = [...m[0].matchAll(/data-record-box="[a-z_]+" data-n="(\d+)"/g)].map((c) => Number(c[1]));
      expect(cells.reduce((x, y) => x + y, 0)).toBe(Number(m[2]));
    }
  });
  it("shows no percentage, no decimal and no rounded figure anywhere", () => {
    const t = visible(html(FULL()));
    expect(t).not.toMatch(/%|percent|\d\.\d|about \d|roughly|nearly/i);
  });
});

describe("the boxes tell the truth (rev 2 N3, scope 8, checklist 12b, 12c)", () => {
  const h = html(FULL());
  it("a Missed post that was looked for is NOT counted under 'Did not go out'", () => {
    const b = boxes(h);
    expect(b.did_not_go_out).toBe(2); // the refused LinkedIn post and the plain Missed one
    expect(b.not_seen_may_be_live).toBe(2); // the post a person looked for, and the Missed post with a look flag
    const t = visible(h);
    expect(t).toContain("1 refused, 1 missed");
    expect(t).toContain("1 not seen when looked for, 1 missed and then not seen");
  });
  it("'Nothing was posted' is never said about a post that may be live", () => {
    const rows = [...h.matchAll(/<tr class="border-b border-line align-top">[\s\S]*?<\/tr>/g)].map((m) => visible(m[0]));
    const may = rows.filter((r) => /Missed, and not seen when looked|Not seen, may be live|Cancelled by me/.test(r));
    expect(may.length).toBe(3);
    for (const r of may) expect(r).not.toMatch(/nothing was posted/i);
    // and the marks' hidden text
    expect([...h.matchAll(/<span class="sr-only">([^<]*)<\/span>/g)].filter((m) => /may be live|not seen/i.test(m[1])).every((m) => !/nothing was posted/i.test(m[1]))).toBe(true);
  });
  it("sent shows its small print: 1 confirmed by me, 1 removed by me later", () => {
    expect(visible(h)).toContain("(1 confirmed by me, 1 removed by me later)");
  });
  it("a cancelled post with a look flag says so and stays in its own box", () => {
    expect(visible(h)).toContain("1 not seen when looked for: it may be live");
    expect(boxes(h).cancelled).toBe(1);
  });
  it("the 'along the way' line is labelled as overlapping and carries the numbers", () => {
    const t = visible(h);
    expect(t).toContain("A post can be in several of these lines, so do not add them up.");
    expect(h).toContain('data-along="had_failed_try">Had a failed try: 4');
    expect(t).toContain("Re-sent by me: 1");
  });
});

describe("R14: one wording at a time for the two numbers with an evidence start", () => {
  it("before the app keeps the evidence it says 'at least', with the reason, and no date", () => {
    const t = visible(html(rd([L({ outcome: "missed", everMissed: true })])));
    expect(t).toMatch(/Missed at some point: at least 1 \(Spectravo does not yet keep the evidence of a Missed post/);
    expect(t).toMatch(/Not sure at some point: at least 0 \(Spectravo does not yet keep the evidence/);
    expect(t).not.toContain("counted from");
  });
  it("after the date is known it says 'counted from <date>' and drops the 'at least' for that number only", () => {
    const t = visible(html(rd([L({ outcome: "missed", everMissed: true })], { missedEvidenceFrom: "2026-12-19" })));
    expect(t).toContain("Missed at some point: 1, counted from 19 Dec 2026");
    expect(t).not.toMatch(/Missed at some point: at least/);
    expect(t).toMatch(/Not sure at some point: at least 0/);
    expect(t).toContain("Counted from: missed posts 19 Dec 2026; posts that were not sure not yet.");
  });
});

describe("the strip and the table (a11y: letters, labels, a table for the same facts)", () => {
  const data = FULL();
  const h = html(data);
  it("one mark per platform post, a letter in each, with its own text for a screen reader", () => {
    expect([...h.matchAll(/<li data-mark="([^"]+)"/g)].length).toBe(11);
    expect(h).toMatch(/<span aria-hidden="true">S<\/span><span class="sr-only">Bluesky, 3 Dec 2026: Sent on try 1<\/span>/);
    expect(h).toContain("Bluesky, 6 Dec 2026: Missed, and not seen when looked");
    expect(h).toContain("Bluesky, 4 Dec 2026: Sent on try 2, re-sent by me");
  });
  it("a mark with a write-up links to its entry, and carries the entry's title in its hidden text", () => {
    const l = data.ledger.lines[2];
    const withEntry = rd(data.ledger.lines as never[], {}, {
      incidents: { entries: [{ id: "missed-9-dec", date: "2026-12-09", severity: "Medium", class: "I3", cause: "me", title: "A post was missed", whatHappened: "x", whatYouWouldHaveSeen: "y", whatChanged: "z", status: "fixed", evidence: [{ label: "fix", href: "https://github.com/dakshsawhneyy/spectravo/commit/abc" }], refs: [l.ref] }] },
    });
    const g = html(withEntry);
    expect(g).toContain(`<a href="#incident-missed-9-dec"`);
    expect(g).toContain('id="incident-missed-9-dec"');
    expect(g).toContain("Has a write-up: A post was missed");
  });
  it("the same facts are in a table with a caption and column headers, and every sent post has its link", () => {
    expect(h).toContain("<caption");
    expect(h).toContain('scope="col"');
    expect(h).toContain('scope="row"');
    expect(h).toContain('href="https://bsky.app/profile/a.bsky.social/post/3kaaa"');
    expect(h).toMatch(/href="https:\/\/bsky\.app[^"]*" target="_blank" rel="noopener noreferrer"/);
    // a post that was removed or not sent has no link
    expect(visible(h)).toContain("Sent, removed by me later");
  });
  it("one H1, headings in order, every section labelled, ids unique", () => {
    expect((h.match(/<h1[\s>]/g) ?? []).length).toBe(1);
    const ids = [...h.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of h.matchAll(/aria-labelledby="([^"]+)"/g)) expect(ids).toContain(m[1]);
    expect((h.match(/<h2[\s>]/g) ?? []).length).toBe(7);
  });
  it("tags 'made while testing' on the mark and in the table, without removing the post from any number", () => {
    const l = data.ledger.lines[0];
    const g = html(rd(data.ledger.lines as never[], {}, { tags: { madeWhileTesting: [l.ref], removedByMe: [] } }));
    expect(g).toContain("Bluesky, 3 Dec 2026: Sent on try 1, made while testing");
    expect(visible(g)).toContain("Made while testing.");
    expect(boxes(g)).toEqual(boxes(h));
  });
});

describe("double posts are per platform with their own N, and 'not checked' is never a zero (R3, checklist 6)", () => {
  const lines = [L({ platform: "linkedin", day: "2026-12-05" }), L({ platform: "linkedin", day: "2026-12-06" }), L({ platform: "bluesky", day: "2026-12-06" })];
  it("a by-hand look shows its date, its window and its own N; a platform nobody looked at says 'not checked yet'", () => {
    const t = visible(html(rd(lines, {}, { checks: { checks: [{ platform: "linkedin", date: "2026-12-21", method: "by_eye", windowFrom: "2026-12-05", windowTo: "2026-12-20", n: 2, result: "none_found", incident: null }] } })));
    expect(t).toContain("LinkedIn: none found in 2, looked at by me on 21 Dec 2026 (posts from 5 Dec 2026 to 20 Dec 2026). That does not mean it cannot happen.");
    expect(t).toContain("Bluesky: not checked yet.");
    expect(t).toContain("X: not checked yet.");
    expect(t).not.toMatch(/none found in 3/);
  });
  it("a found double post points at its incident", () => {
    const e = { id: "double-6-dec", date: "2026-12-21", severity: "High", class: "I2", cause: "spectravo", title: "A double post", whatHappened: "x", whatYouWouldHaveSeen: "y", whatChanged: "z", status: "open", evidence: [{ label: "note", href: "https://github.com/dakshsawhneyy/spectravo/commit/abc" }], refs: [] as string[] };
    const t = visible(html(rd(lines, {}, { incidents: { entries: [e as never] }, checks: { checks: [{ platform: "bluesky", date: "2026-12-21", method: "by_eye", windowFrom: "2026-12-06", windowTo: "2026-12-20", n: 1, result: "found", incident: "double-6-dec" }] } })));
    expect(t).toContain("Bluesky: a double post was found: see the incident double-6-dec.");
  });
});

describe("incidents on the page", () => {
  const l = L({ everFailed: true, outcome: "not_posted_platform_said_so", tries: 1, path: ["refused"] });
  const e = (id: string, date: string, over: Record<string, unknown> = {}) => ({ id, date, severity: "Medium", class: "I3", cause: "platform", title: `Entry ${id}`, whatHappened: "It was refused.", whatYouWouldHaveSeen: "A failed post.", whatChanged: "Nothing.", status: "accepted", evidence: [{ label: "the note", href: "https://github.com/dakshsawhneyy/spectravo/commit/abc" }], refs: [l.ref], ...over });
  it("lists newest first with severity, cause, class, status, the three plain sections and evidence", () => {
    const h = html(rd([l], {}, { incidents: { entries: [e("older-one", "2026-12-01") as never, e("newer-one", "2026-12-20") as never] } }));
    const section = h.slice(h.indexOf("data-record-incidents"));
    expect(section.indexOf("Entry newer-one")).toBeGreaterThan(-1);
    expect(section.indexOf("Entry newer-one")).toBeLessThan(section.indexOf("Entry older-one"));
    const t = visible(h);
    expect(t).toContain("Medium · 20 Dec 2026 · cause: the platform · A post that did not go out, or may not have · accepted");
    expect(t).toContain("What happened: It was refused.");
    expect(t).toContain("What you would have seen: A failed post.");
    expect(t).toContain("What changed: Nothing.");
    expect(t).toContain("Covers 1 platform post.");
    expect(h).toContain('rel="noopener noreferrer"');
  });
  it("is titled 'we know about', never 'all incidents', and says what it cannot catch", () => {
    const t = visible(html(rd([])));
    expect(t).toContain("Incidents we know about");
    expect(t).toContain("This list does not catch what the database cannot see");
  });
});

describe("what the page says (R8, scope 8, 'no claims not true today')", () => {
  const sets: [string, RecordData][] = [["empty", rd([])], ["full", FULL()], ["dated", rd(FULL().ledger.lines as never[], { missedEvidenceFrom: "2026-12-19", unsureEvidenceFrom: "2026-12-20" })]];
  const all = (d: RecordData) => visible(html(d));
  it.each(sets)("%s: no banned claim", (_n, d) => expect(findBanned(all(d), BANNED)).toEqual([]));
  it.each(sets)("%s: nothing the docs or the tool pages list as not true yet", (_n, d) => {
    const t = all(d).toLowerCase();
    for (const c of [...docsClaims.claims, ...toolClaims.claims]) expect(t, c.phrase).not.toContain(c.phrase.toLowerCase());
  });
  it.each(sets)("%s: none of the jargon the docs and tool pages avoid", (_n, d) => {
    const t = all(d);
    for (const w of [...docsWords.avoid, ...toolWords.avoid]) expect(new RegExp(String.raw`(^|[^\p{L}\p{N}])${w.replace(/\s+/g, String.raw`\s+`)}`, "iu").test(t), w).toBe(false);
  });
  it("says what is true today about each platform from the site's one list, and nothing about X working", () => {
    const t = all(rd([]));
    expect(t).toContain("Bluesky works today. LinkedIn and X are in progress.");
  });
  it("is first person, says the page is not live and is updated by hand", () => {
    const t = all(FULL());
    expect(t).toContain("This is the record of my own Spectravo, posting my own posts. Nothing is rounded.");
    expect(t).toContain("It is not live: I update it by hand");
    expect(t).toContain("Last updated 24 Dec 2026 (UTC). Counting from 3 Dec 2026.");
    expect(t).toContain("One person, small numbers.");
  });
  it("the LinkedIn note says it cannot be read back (checklist 8), next to the numbers", () => {
    expect(all(FULL())).toMatch(/LinkedIn: .*"Sent" means LinkedIn answered "created"\. LinkedIn posts cannot be read back/);
  });
});

describe("the page frame (R5, build stop)", () => {
  it("renders with the site header and footer, a policy that forbids forms and requests to other sites, and one H1", () => {
    const h = renderToStaticMarkup(<ReportCardPage />);
    expect(h).toContain("form-action &#x27;none&#x27;");
    expect(h).toContain("connect-src &#x27;self&#x27;");
    expect((h.match(/<h1[\s>]/g) ?? []).length).toBe(1);
    expect(h).toContain("<main");
    expect(h).not.toContain("<form");
  });
  it("stops the build (throws) when the data breaks a rule: a flagged post with no write-up", () => {
    expect(() => renderToStaticMarkup(<ReportCardPage data={rd([L({ everFailed: true })])} />)).toThrow(/R7/);
  });
});

describe("S-307 F3: no sentence says more than the data knows", () => {
  const t = visible(html(FULL()));
  const method = visible(html(rd([])));
  it("(a) 'I looked' is said only where a person looked: a lookup by Spectravo, or LinkedIn's 'may already be live', is not 'I looked'", () => {
    const byLookup = (o: Record<string, unknown>) => JSON.stringify(labelOf(L({ maybeLive: true, lookedNotSeen: false, everFailed: true, ...o } as never)));
    expect(byLookup({ outcome: "missed", everMissed: true })).not.toMatch(/I looked/);
    expect(byLookup({ outcome: "cancelled", path: [], tries: 0 })).not.toMatch(/I looked/);
    expect(byLookup({ outcome: "not_seen_may_be_live" })).not.toMatch(/I looked/);
    const byMe = (o: Record<string, unknown>) => JSON.stringify(labelOf(L({ lookedNotSeen: true, everFailed: true, ...o } as never)));
    expect(byMe({ outcome: "missed", everMissed: true })).toMatch(/I looked and did not see it/);
    expect(byMe({ outcome: "cancelled", path: [], tries: 0 })).toMatch(/I looked and did not see it/);
    expect(byMe({ outcome: "not_seen_may_be_live" })).toMatch(/I looked and did not see it/);
  });
  it("(a) the box note and the word list do not say 'I looked' for what a lookup found either", () => {
    expect(t).not.toContain("not seen when I looked");
    expect(t).not.toContain("that I had looked for");
    expect(t).toContain("1 not seen when looked for: it may be live");
  });
  it("(b) the page does not say that no number on it is typed by hand: it names the two things that are", () => {
    expect(method).not.toMatch(/no number on it is typed by hand/);
    expect(method).toMatch(/the counts are not typed into it/);
    expect(method).toMatch(/typed by hand: the incident entries and the double-post looks/);
    expect(method).toMatch(/cannot tell a made-up line from a real one/);
  });
  it("(c) a refusal is not always 'the platform': Spectravo also stops a post before it sends (no connection, no key)", () => {
    const refused = JSON.stringify(labelOf(L({ outcome: "not_posted_platform_said_so", everFailed: true, path: ["refused"] })));
    expect(refused).not.toMatch(/The platform refused it/);
    expect(refused).toMatch(/Nothing was posted/);
    expect(t).not.toContain("refused by the platform");
    expect(t).toContain("1 refused, 1 missed");
    expect(method).not.toMatch(/The platform refused it, or/);
    expect(method).toMatch(/by the platform or by Spectravo before it sent anything/);
  });
  it("(d) 'account names' are left out except the public handle that sits inside every sent post's link", () => {
    expect(method).toMatch(/account names \(except my public handle, which is part of the address of each sent post's link\)/);
  });
  it("(e) it does not say a build check does something the repository does not run: it says what is run, and what cannot be told", () => {
    expect(method).not.toMatch(/a script and a build check refuse/);
    expect(method).toMatch(/before each release/);
  });
  it("(f) S-320 N6: it does not say every saved version is compared; it says which rules read the main line and which read every commit that reached main", () => {
    expect(method).not.toMatch(/compare every saved version/);
    expect(method).toMatch(/compare the saved versions of the ledger along the main line of history, each with the next, and refuse a deleted line, a flag turned off or an attempt record that got shorter/);
    expect(method).toMatch(/A failure turned into a success without a written reason is refused on every saved version that reached main, merged branches included/);
    expect(method).toMatch(/The first three are not checked inside a merged branch/);
  });
});

describe("S-307 F5: the numbers under the boxes and in the double-post lines are the right ones (S-302 mutants W2 and W3)", () => {
  const miss = (over: Record<string, unknown> = {}) => L({ outcome: "missed", everMissed: true, ...over } as never);
  it("W2: 'N refused, M missed' counts refused posts and Missed posts WITHOUT a look; the other box counts the ones with a look (the counts differ here, so a mix-up shows)", () => {
    const t = visible(html(rd([miss(), miss(), miss({ maybeLive: true }), L({ outcome: "not_posted_platform_said_so", everFailed: true, path: ["refused"], tries: 1 }), L({ outcome: "not_posted_platform_said_so", everFailed: true, path: ["refused"], tries: 1 }), L({ outcome: "not_posted_platform_said_so", everFailed: true, path: ["refused"], tries: 1 })])));
    expect(t).toContain("5 Did not go out 3 refused, 2 missed");
    expect(t).toContain("1 Not seen, may be live 0 not seen when looked for, 1 missed and then not seen");
  });
  it("W3: a double-post line shows the look's own number of posts, not the number of posts on the platform", () => {
    const lines = Array.from({ length: 15 }, () => L());
    const look = { platform: "bluesky", date: "2026-12-20", method: "by_eye", windowFrom: "2026-12-01", windowTo: "2026-12-19", n: 5, result: "none_found", incident: null };
    const t = visible(html(rd(lines, {}, { checks: { checks: [look] } as never })));
    expect(t).toContain("Bluesky: none found in 5, looked at by me on 20 Dec 2026 (posts from 1 Dec 2026 to 19 Dec 2026).");
    expect(t).not.toContain("none found in 15");
  });
});
