// S-178 N1 (Skeptic S-176): the person looked ONCE at minute 5 ("It is not there: let me edit"), then pressed "Schedule it again", and then the post was
// CANCELLED (E7), went MISSED because the worker was down (E8) or was PAUSED because the login ended. No new attempt was ever made, so the newest attempt
// is still the one the person looked for. The screens must not say "Nothing was posted" for it, and the warning must sit above "Post it now".
// Everything is read from real rows (Postgres + FakeLinkedIn) through the REAL page functions, the real buttons' functions and the real dispatcher.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let signedIn: { userId: string; workspaceId: string; email: string } | null = null;
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => signedIn }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
  useRouter: () => ({ refresh: () => {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
// The shared page frame may hold async server components (A4's expiry banner reads the database). The sync renderer cannot wait for them, and the frame is not what is tested here.
vi.mock("@/components/sv/sv-shell", () => ({
  SvShell: ({ children }: { children: ReactNode }) => createElement("div", { "data-testid": "shell" }, children),
  whoIs: (email: string) => ({ name: email, initials: "T" }),
}));

import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { readAlertConfig, type AlertMessage } from "@/lib/alerts";
import { letMeEdit } from "@/lib/check-by-hand";
import { cancelVariant } from "@/lib/schedule";
import { expireConnection } from "@/lib/connection-expiry";
import { LINKEDIN_HUMAN_CHECK_AFTER_MS } from "@/providers/linkedin-config";
import PostStatusPage from "@/app/posts/[id]/page";
import WeekPage from "@/app/week/page";

const url = process.env.TEST_DATABASE_URL;
const GATE = LINKEDIN_HUMAN_CHECK_AFTER_MS;
const DAY = 86_400_000;
const NOTHING = /Nothing was posted/i;
/** The facts a person needs: they looked, it can still show up later, Spectravo cannot check. */
const TRUE_WORDS = ["did not see this post", "can still show up later", "Spectravo cannot check LinkedIn for you"];
const WARNING = "you will have the same post twice";
const WAIT = "wait 10 minutes";

describe.skipIf(!url)("N1: after 'Let me edit' + 'Schedule it again', a Cancelled / Missed / Paused post does not say 'Nothing was posted' (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let liConnection = "";
  let n = 0;

  beforeAll(async () => {
    delete process.env.NTFY_TOPIC;
    process.env.DISCORD_WEBHOOK_URL = "http://127.0.0.1:9/api/webhooks/1/x";
    for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
    await li.start();
    process.env.LINKEDIN_BASE_URL = li.url;
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId, userId: p.userId, platform: "linkedin",
      credentials: { accessToken: li.issueToken(), refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + 60 * DAY), hardExpiresAt: new Date(Date.now() + 60 * DAY), scopes: "openid profile w_member_social", refreshTokenOptional: true,
    });
    if (!saved.ok) throw new Error(`connection not saved: ${saved.reason}`);
    liConnection = saved.connectionId;
    signedIn = { userId: p.userId, workspaceId: p.workspaceId, email: "n1@example.test" };
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    delete process.env.LINKEDIN_BASE_URL;
    delete process.env.DISCORD_WEBHOOK_URL;
    await li.stop();
    await p?.cleanup();
  }, 60_000);

  /** A LinkedIn post whose answer was lost 5+ minutes ago, settled by the person with "It is not there: let me edit", then scheduled again for `at`. */
  async function editedAndScheduled(label: string, at: "tomorrow" | "soon") {
    const text = `N1 ${label} ${++n}`;
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
    const r = await p.moveDraft(d.postId, { kind: "now" });
    if (!r.ok) throw new Error(JSON.stringify(r));
    const variantId = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, liConnection])).rows[0].id as string;
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(variantId);
    const attemptId = (await p.attempts(variantId))[0].id as string;
    await p.pool.query("update publish_attempts set started_at = now() - make_interval(secs => $2::double precision), finished_at = now() - make_interval(secs => $3::double precision) where id = $1", [attemptId, (GATE + 61_000) / 1000, (GATE + 60_000) / 1000]);
    const res = await letMeEdit({ workspaceId: p.workspaceId, variantId, attemptId });
    if (!res.ok) throw new Error(JSON.stringify(res));
    const when = new Date(Date.now() + (at === "tomorrow" ? DAY : 3_600_000)).toISOString().slice(0, 16);
    const sch = await p.reschedule({ workspaceId: p.workspaceId, variantId, at: { kind: "local", localDateTime: when, timeZone: "UTC" } });
    if (!sch.ok) throw new Error(`schedule it again refused: ${JSON.stringify(sch)}`);
    return { variantId, postId: d.postId, text, attemptId };
  }
  const flat = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  const tabCard = (html: string) => /<article[^>]*data-testid="tab-linkedin"[\s\S]*?<\/article>/.exec(html)?.[0] ?? "";
  const byId = (html: string, id: string) => flat(new RegExp(`<[^>]*data-testid="${id}"[^>]*>([\\s\\S]*?)</(?:p|form|section|li|div)>`).exec(html)?.[1] ?? "");
  async function postPage(postId: string) {
    return renderToStaticMarkup(await PostStatusPage({ params: Promise.resolve({ id: postId }), searchParams: Promise.resolve({}) }));
  }
  const weekPage = async () => renderToStaticMarkup(await WeekPage({ searchParams: Promise.resolve({ view: "list" }) }));
  const weekRow = (html: string, text: string) => flat(new RegExp(`<li[^>]*data-testid="week-row"[^>]*>(?:(?!</li>)[\\s\\S])*?${text}[\\s\\S]*?</li>`).exec(html)?.[0] ?? "");
  const sectionLine = (html: string, id: string) => flat(/<p class="sec-sub">([\s\S]*?)<\/p>/.exec(new RegExp(`<section[^>]*data-testid="${id}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? "")?.[1] ?? "");
  /** The warning sits right above BOTH buttons that send the post again. */
  function expectWarningAboveButtons(card: string) {
    const note = flat(byId(card, "post-again-note"));
    expect(note).toContain(WARNING);
    expect(note).toContain(WAIT);
    const at = (needle: string) => card.indexOf(needle);
    expect(at('data-testid="post-again-note"')).toBeGreaterThan(-1);
    expect(at('data-testid="post-again-note"')).toBeLessThan(at(">Post it now<"));
    expect(at('data-testid="post-again-note"')).toBeLessThan(at(">Schedule it<"));
  }
  async function dispatchFor(text: string) {
    const got: AlertMessage[] = [];
    await p.dispatch.dispatchAlerts(async (_c, m) => { got.push(m); return { ok: true }; }, readAlertConfig());
    return got.filter((m) => m.body.includes(text));
  }

  it("CONTROL: an ordinary Cancelled post (nobody looked for it) keeps 'Nothing was posted' and has no such note", async () => {
    const text = `N1 control ${++n}`;
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
    const r = await p.moveDraft(d.postId, { kind: "local", localDateTime: new Date(Date.now() + DAY).toISOString().slice(0, 16), timeZone: "UTC" });
    if (!r.ok) throw new Error(JSON.stringify(r));
    const variantId = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, liConnection])).rows[0].id as string;
    expect((await cancelVariant({ workspaceId: p.workspaceId, variantId })).ok).toBe(true);
    const card = tabCard(await postPage(d.postId));
    expect(flat(card)).toContain("You cancelled this post. Nothing was posted.");
    expect(card).not.toContain("post-again-note");
  });

  it("E7: Let me edit -> Schedule it again -> Cancel: the card says what is true, and the warning is above 'Post it now' and 'Schedule it'", async () => {
    const s = await editedAndScheduled("e7", "tomorrow");
    expect((await p.attempts(s.variantId)).length).toBe(1); // no new attempt was ever made
    expect((await cancelVariant({ workspaceId: p.workspaceId, variantId: s.variantId })).ok).toBe(true);
    const card = tabCard(await postPage(s.postId));
    expect(card).toContain('data-testid="tab-linkedin"');
    const text = flat(card);
    expect(text).toContain("You cancelled this post");
    for (const w of TRUE_WORDS) expect(text, w).toContain(w);
    expect(text).not.toMatch(NOTHING);
    expectWarningAboveButtons(card);
  });

  it("E8: Let me edit -> Schedule it again -> the worker is down past the grace -> Missed: the card, the /week row, the Missed line, the top lines and the alert all agree", async () => {
    const s = await editedAndScheduled("e8", "soon");
    await p.pool.query("update alerts set status = 'sent' where workspace_id = $1 and status <> 'sent'", [p.workspaceId]);
    await p.setDue(s.variantId, -60 * 60_000);
    await p.sweep.markMissed();
    expect((await p.variant(s.variantId)).status).toBe("missed");
    expect((await p.attempts(s.variantId)).length).toBe(1);
    // the post page
    const card = tabCard(await postPage(s.postId));
    const text = flat(card);
    expect(text).toContain("Missed");
    for (const w of TRUE_WORDS) expect(text, w).toContain(w);
    expect(text).not.toMatch(NOTHING);
    expectWarningAboveButtons(card);
    // /week: the row, the Missed section line, the two top lines
    const html = await weekPage();
    const row = weekRow(html, s.text);
    expect(row).toContain("not posted late");
    for (const w of TRUE_WORDS) expect(row, w).toContain(w);
    expect(row).not.toMatch(NOTHING);
    expect(sectionLine(html, "week-missed")).not.toMatch(NOTHING);
    expect(sectionLine(html, "week-missed")).toContain("you looked for");
    // the proven line must NOT count this post (it ends "Nothing was posted for it"); the looked line does
    expect(byId(html, "needs-you")).toBe("");
    const looked = byId(html, "looked-not-seen");
    expect(looked).toMatch(/^1 post: you looked/);
    expect(looked).not.toMatch(NOTHING);
    // the missed alert (real dispatcher)
    const alerts = await dispatchFor(s.text);
    expect(alerts.length).toBeGreaterThan(0);
    for (const m of alerts) {
      const all = `${m.title} ${m.body}`;
      expect(all).not.toMatch(NOTHING);
      expect(m.title).not.toMatch(/NOT posted/);
      for (const w of TRUE_WORDS) expect(all, w).toContain(w);
      expect(all).toContain(WARNING);
      expect(m.body.indexOf(WARNING)).toBeLessThan(m.body.indexOf("Post it now"));
    }
  });

  it("PAUSED: Let me edit -> Schedule it again -> the login ends -> Paused: no 'Nothing was posted' on the card or on /week, and the proven line does not count it", async () => {
    const s = await editedAndScheduled("paused", "tomorrow");
    const r = await expireConnection(p.pool as never, { workspaceId: p.workspaceId, connectionId: liConnection, reason: "token_rejected" });
    try {
      expect(r.flipped).toBe(true);
      expect((await p.variant(s.variantId)).status).toBe("paused");
      const text = flat(tabCard(await postPage(s.postId)));
      expect(text).toContain("Paused");
      for (const w of TRUE_WORDS) expect(text, w).toContain(w);
      expect(text).not.toMatch(NOTHING);
      const html = await weekPage();
      const row = weekRow(html, s.text);
      for (const w of TRUE_WORDS) expect(row, w).toContain(w);
      expect(row).not.toMatch(NOTHING);
      expect(sectionLine(html, "week-paused")).not.toMatch(NOTHING);
      expect(byId(html, "needs-you")).toBe("");
      expect(byId(html, "looked-not-seen")).toMatch(/^2 posts: you looked/);
    } finally {
      await p.pool.query("update connections set status = 'active', status_reason = null where id = $1", [liConnection]);
    }
  });
});
