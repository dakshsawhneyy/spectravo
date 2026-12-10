import { describe, expect, it } from "vitest";
import { firstLine, summarizePost } from "./post-list-view";
import type { PostListItem, PostListTab } from "./post-view";

const opts = { graceMinutes: 15, maxAttempts: 4, now: new Date("2026-12-06T10:00:00Z") };
const tab = (platform: PostListTab["platform"], over: Partial<PostListTab> = {}): PostListTab => ({
  variantId: `v-${platform}`, platform, status: "draft", body: "Hello there\nsecond line", connected: false, included: true, scheduledAt: null, scheduledTimezone: null,
  retryAt: null, externalUrl: null, attemptStatus: null, attemptError: null, attemptCount: 0, ...over,
});
const item = (tabs: PostListTab[], main = "Hello there\nsecond line", allDraft = tabs.every((t) => t.status === "draft")): PostListItem => ({ postId: "p1", main, updatedAt: new Date(), tabs, allDraft });
const sched = { status: "scheduled", connected: true, scheduledAt: new Date("2026-12-07T03:30:00Z"), scheduledTimezone: "Asia/Kolkata" };

describe("one row per post, one chip per tab", () => {
  it("a post with four tabs is ONE summary with FOUR chips, in plain words: Coming soon / Not connected / Switched off, never 'copy only'", () => {
    const s = summarizePost(item([tab("bluesky", sched), tab("x"), tab("linkedin", { connected: true, included: false }), tab("threads")]), opts);
    expect(s.chips.map((c) => c.text)).toEqual([
      "Bluesky · Scheduled Mon, 7 Dec 2026, 09:00", "X · Coming soon", "LinkedIn · Switched off", "Threads · Coming soon",
    ]);
    expect(s.state).toBe("scheduled");
    expect(s.title).toBe("Hello there");
    expect(s.href).toBe("/posts/p1");
    expect(s.when).toBe("Next: Mon, 7 Dec 2026, 09:00");
  });

  it("S-099 F1: Bluesky not connected says 'Not connected' (connecting helps); X/LinkedIn/Threads say 'Coming soon' (it would not help)", () => {
    const s = summarizePost(item([tab("bluesky"), tab("x"), tab("linkedin"), tab("threads")]), opts);
    expect(s.chips.map((c) => c.text)).toEqual(["Bluesky · Not connected", "X · Coming soon", "LinkedIn · Coming soon", "Threads · Coming soon"]);
  });

  it("copy-only and left-out tabs are NEVER called 'draft' next to scheduled ones", () => {
    const s = summarizePost(item([tab("bluesky", sched), tab("x")]), opts);
    expect(s.chips.filter((c) => /draft/i.test(c.text))).toEqual([]);
  });

  it("an all-draft post opens the composer; its state is draft", () => {
    const s = summarizePost(item([tab("bluesky", { connected: true }), tab("x")]), opts);
    expect(s).toMatchObject({ state: "draft", href: "/compose/p1" });
    expect(s.chips[0].text).toBe("Bluesky · Draft");
  });

  it("a post with nothing connected says why, in plain words (the connect screen shows this line)", () => {
    const s = summarizePost(item([tab("bluesky"), tab("x")]), opts);
    expect(s.state).toBe("draft");
    expect(s.when).toBe("Nothing is sent: Bluesky is not connected");
  });

  it("S-099 F1: nothing on the calendar because every platform is switched off, or because no platform can be posted to yet", () => {
    expect(summarizePost(item([tab("bluesky", { connected: true, included: false }), tab("x")]), opts).when).toBe("Nothing is sent: every platform is switched off");
    expect(summarizePost(item([tab("x"), tab("linkedin")]), opts).when).toBe("Nothing is sent: Spectravo cannot post to these platforms yet");
  });

  it("S-099 F1: no text a first-time user sees on the list uses the old jargon", () => {
    const rows = [
      summarizePost(item([tab("bluesky"), tab("x"), tab("linkedin"), tab("threads")]), opts),
      summarizePost(item([tab("bluesky", { connected: true, included: false }), tab("x")]), opts),
      summarizePost(item([tab("x"), tab("linkedin")]), opts),
      summarizePost(item([tab("bluesky", sched), tab("x"), tab("linkedin", { connected: true, included: false })]), opts),
    ];
    const all = rows.flatMap((r) => [r.when ?? "", ...r.chips.map((c) => c.text)]).join(" | ");
    expect(all).not.toMatch(/copy.only|left out|\btab\b|frozen/i);
  });

  it("a failure is never hidden behind a success", () => {
    const s = summarizePost(item([tab("bluesky", sched), tab("x", { connected: true, status: "failed", attemptError: "Rejected." })]), opts);
    expect(s.state).toBe("failed");
  });

  it("a live tab and a scheduled tab: the row is scheduled (something is still to come)", () => {
    const s = summarizePost(item([tab("bluesky", { connected: true, status: "published", externalUrl: "https://bsky.app/x" }), tab("x", { ...sched })]), opts);
    expect(s.state).toBe("scheduled");
    expect(s.chips[0].text).toBe("Bluesky · Live");
  });

  it("an empty main text gets a name; a long first line is cut", () => {
    expect(firstLine("   \n  ")).toBe("Untitled draft");
    expect(firstLine("a".repeat(200)).length).toBe(90);
    expect(firstLine("a".repeat(200)).endsWith("\u2026")).toBe(true);
  });

  it("the text is only ever data: a tag in the title stays a tag (the page renders it as text)", () => {
    expect(summarizePost(item([tab("bluesky")], "<script>alert(1)</script>"), opts).title).toBe("<script>alert(1)</script>");
  });
});

describe("the title is never text that did not go out (S-063 R3)", () => {
  const live = { connected: true, status: "published" as const, externalUrl: "https://bsky.app/x" };
  it("main text edited after Bluesky went out: the title is what Bluesky got", () => {
    const s = summarizePost(item([tab("bluesky", { ...live, body: "Written in tab A." }), tab("x")], "Written in tab A. typed in stale tab B"), opts);
    expect(s.title).toBe("Written in tab A.");
    expect(s.chips[0].text).toBe("Bluesky · Live");
  });
  it("a scheduled tab that holds older text than the main text: the title is the scheduled text", () => {
    const s = summarizePost(item([tab("x"), tab("bluesky", { ...sched, body: "Original text." })], "Original text. EDITED LATER"), opts);
    expect(s.title).toBe("Original text.");
  });
  it("the first tab that left draft decides, even when another tab is still a draft with the new text", () => {
    const s = summarizePost(item([tab("threads", { connected: true, body: "New main text" }), tab("bluesky", { ...sched, body: "Old text\nline 2" })], "New main text"), opts);
    expect(s.title).toBe("Old text");
  });
  it("nothing changed after sending: the title is the main text, as before", () => {
    const s = summarizePost(item([tab("bluesky", { ...live, body: "Same text" })], "Same text"), opts);
    expect(s.title).toBe("Same text");
  });
  it("only drafts: the title is the main text, whatever the draft tabs hold", () => {
    const s = summarizePost(item([tab("bluesky", { connected: true, body: "old draft body" })], "Fresh main"), opts);
    expect(s.title).toBe("Fresh main");
  });
});

import { emptyListWords } from "./post-list-view";
describe("the empty list says what to do next (S-130 S6)", () => {
  it("teaches the first step in plain words and, with no account connected, the second; with a login that stopped working, 'reconnect' (S-131 I2)", () => {
    const sent = emptyListWords("active");
    const not = emptyListWords("none");
    const broken = emptyListWords("reconnect");
    expect(`${sent.lead} ${sent.link}${sent.after}`).toBe("No posts yet. Write your first post: you see how it looks on each platform before anything is sent.");
    expect(`${not.lead} ${not.link}${not.after}`).toBe("No posts yet. Write your first post: you see how it looks on each platform before anything is sent. To send it, connect Bluesky above.");
    expect(`${broken.lead} ${broken.link}${broken.after}`).toBe("No posts yet. Write your first post: you see how it looks on each platform before anything is sent. To send it, reconnect Bluesky above.");
    for (const w of [sent, not, broken]) expect(`${w.lead}${w.link}${w.after}`).not.toMatch(/\b(oauth|token|api|provider|queue|worker|payload|draft state)\b/i);
  });
});
