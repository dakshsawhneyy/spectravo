// S-178 N2 (Skeptic S-176): the person looked ONCE ("It is not there"), then a NEW try was made and it failed for good:
//   E4: Let me edit -> Post it now (same words) -> the platform refuses the identical text (422, duplicate world): the FIRST post is LIVE.
//   E5: Send again -> the new try gets a 400.
// The look on the OLDER attempt must not be forgotten: no bare "Nothing was posted" about the post, the warning stays above "Post it now" and
// /week does not count the post as proven-not-posted. Real rows (Postgres + FakeLinkedIn), the real page functions, the real buttons, the real dispatcher.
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
import { letMeEdit, sendAgain } from "@/lib/check-by-hand";
import { LINKEDIN_HUMAN_CHECK_AFTER_MS } from "@/providers/linkedin-config";
import PostStatusPage from "@/app/posts/[id]/page";
import WeekPage from "@/app/week/page";

const url = process.env.TEST_DATABASE_URL;
const GATE = LINKEDIN_HUMAN_CHECK_AFTER_MS;
/** "Nothing was posted" about the POST. "Nothing was posted by this attempt" is true about one try and is allowed. */
const BARE_NOTHING = /Nothing was posted(?! by this attempt)/i;
const TRUE_WORDS = ["did not see this post", "can still show up later", "Spectravo cannot check LinkedIn for you"];
const WARNING = "you will have the same post twice";

describe.skipIf(!url)("N2: a NEW try fails for good after the person looked: the look is not forgotten (Postgres + FakeLinkedIn)", () => {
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
      tokenExpiresAt: new Date(Date.now() + 60 * 86_400_000), hardExpiresAt: new Date(Date.now() + 60 * 86_400_000), scopes: "openid profile w_member_social", refreshTokenOptional: true,
    });
    if (!saved.ok) throw new Error(`connection not saved: ${saved.reason}`);
    liConnection = saved.connectionId;
    signedIn = { userId: p.userId, workspaceId: p.workspaceId, email: "n2@example.test" };
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    delete process.env.LINKEDIN_BASE_URL;
    delete process.env.DISCORD_WEBHOOK_URL;
    await li.stop();
    await p?.cleanup();
  }, 60_000);

  const flat = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  const tabCard = (html: string) => /<article[^>]*data-testid="tab-linkedin"[\s\S]*?<\/article>/.exec(html)?.[0] ?? "";
  const byId = (html: string, id: string) => flat(new RegExp(`<[^>]*data-testid="${id}"[^>]*>([\\s\\S]*?)</(?:p|form|section|li|div)>`).exec(html)?.[1] ?? "");
  const postPage = async (postId: string) => renderToStaticMarkup(await PostStatusPage({ params: Promise.resolve({ id: postId }), searchParams: Promise.resolve({}) }));
  const weekPage = async () => renderToStaticMarkup(await WeekPage({ searchParams: Promise.resolve({ view: "list" }) }));
  const weekRow = (html: string, text: string) => flat(new RegExp(`<li[^>]*data-testid="week-row"[^>]*>(?:(?!</li>)[\\s\\S])*?${text}[\\s\\S]*?</li>`).exec(html)?.[0] ?? "");
  const sectionLine = (html: string, id: string) => flat(/<p class="sec-sub">([\s\S]*?)<\/p>/.exec(new RegExp(`<section[^>]*data-testid="${id}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? "")?.[1] ?? "");

  /** A LinkedIn post whose answer was lost 5+ minutes ago (the first post IS live on the fake). */
  async function stuck(label: string) {
    const text = `N2 ${label} ${++n}`;
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
    const r = await p.moveDraft(d.postId, { kind: "now" });
    if (!r.ok) throw new Error(JSON.stringify(r));
    const variantId = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, liConnection])).rows[0].id as string;
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(variantId);
    const attemptId = (await p.attempts(variantId))[0].id as string;
    await p.pool.query("update publish_attempts set started_at = now() - make_interval(secs => $2::double precision), finished_at = now() - make_interval(secs => $3::double precision) where id = $1", [attemptId, (GATE + 61_000) / 1000, (GATE + 60_000) / 1000]);
    expect(li.postsWithText(text).length).toBe(1);
    return { variantId, postId: d.postId, attemptId, text };
  }
  const codes = async (variantId: string) => (await p.attempts(variantId)).map((a) => `${a.attempt_number}:${a.status}/${a.error_code ?? ""}`);
  async function dispatchFor(text: string) {
    const got: AlertMessage[] = [];
    await p.dispatch.dispatchAlerts(async (_c, m) => { got.push(m); return { ok: true }; }, readAlertConfig());
    return got.filter((m) => m.body.includes(text));
  }

  /** What every screen must say once a new try has failed for good and an OLDER attempt was only looked for. */
  async function expectLookNotForgotten(s: { postId: string; text: string }, whatTheTryWas: RegExp) {
    const card = tabCard(await postPage(s.postId));
    const text = flat(card);
    expect(text).toContain("Failed");
    expect(text).toMatch(whatTheTryWas);
    for (const w of TRUE_WORDS) expect(text, w).toContain(w);
    expect(text).not.toMatch(BARE_NOTHING);
    // the warning is right above the button that sends it again
    const note = byId(card, "post-again-note");
    expect(note).toContain(WARNING);
    expect(card.indexOf('data-testid="post-again-note"')).toBeGreaterThan(-1);
    expect(card.indexOf('data-testid="post-again-note"')).toBeLessThan(card.indexOf(">Post it now<"));
    // /week: the row, the Failed line, the top lines
    const html = await weekPage();
    const row = weekRow(html, s.text);
    for (const w of TRUE_WORDS) expect(row, w).toContain(w);
    expect(row).not.toMatch(BARE_NOTHING);
    expect(sectionLine(html, "week-failed")).not.toMatch(BARE_NOTHING);
    // the proven line ("N posts failed. Nothing was posted for them") must not count this post: it may be live
    expect(byId(html, "needs-you")).toBe("");
    expect(byId(html, "looked-not-seen")).toMatch(/^\d+ posts?: you looked/);
    // the alert for the new failure
    const alerts = await dispatchFor(s.text);
    expect(alerts.length).toBeGreaterThan(0);
    for (const m of alerts) {
      const all = `${m.title} ${m.body}`;
      expect(all).not.toMatch(BARE_NOTHING);
      for (const w of TRUE_WORDS) expect(all, w).toContain(w);
      expect(m.body).toContain(WARNING);
      expect(m.body.indexOf(WARNING)).toBeLessThan(m.body.indexOf("Open it to fix or try again"));
    }
    return alerts;
  }

  it("CONTROL: a post that fails for good and nobody looked for keeps 'Nothing was posted', no note, and /week counts it as proven", async () => {
    const text = `N2 control ${++n}`;
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
    const r = await p.moveDraft(d.postId, { kind: "now" });
    if (!r.ok) throw new Error(JSON.stringify(r));
    const variantId = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, liConnection])).rows[0].id as string;
    li.postQueue.push({ status: 400, body: { status: 400, code: "INVALID_VALUE", message: "synthetic: refused" } });
    await p.publish.publishVariant(variantId);
    const card = tabCard(await postPage(d.postId));
    expect(flat(card)).toContain("Nothing was posted.");
    expect(card).not.toContain("post-again-note");
    const html = await weekPage();
    expect(weekRow(html, text)).toContain("Nothing was posted");
    expect(byId(html, "needs-you")).toContain("Nothing was posted for it");
    // the alert too: the stored sentence untouched, and no warning about a look nobody made
    const alerts = await dispatchFor(text);
    expect(alerts.length).toBeGreaterThan(0);
    for (const m of alerts) {
      expect(m.body).toContain("Nothing was posted.");
      expect(m.body).not.toContain("same post twice");
    }
    // leave the Failed list: the next tests read that line for THEIR post alone
    await p.pool.query("update post_variants set status = 'cancelled' where id = $1", [variantId]);
  });

  it("E4: Let me edit -> Post it now (same words) -> the platform refuses the identical text (422) while the FIRST post is live", async () => {
    li.world.duplicateSend = "refuses-422";
    try {
      const s = await stuck("e4");
      expect((await letMeEdit({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId })).ok).toBe(true);
      const pn = await p.reschedule({ workspaceId: p.workspaceId, variantId: s.variantId, at: { kind: "now" } });
      expect(pn.ok).toBe(true);
      await p.publish.publishVariant(s.variantId);
      expect(await codes(s.variantId)).toEqual(["1:failed/confirmed_absent_by_user", expect.stringMatching(/^2:failed\//)]);
      expect((await p.variant(s.variantId)).status).toBe("failed");
      expect(li.postsWithText(s.text).length).toBe(1); // the first one is live, the second was refused
      await expectLookNotForgotten(s, /Nothing was posted by this attempt/);
    } finally {
      li.world.duplicateSend = "creates-second";
    }
  });

  it("E5: Send again -> the new try gets a 400: the card does not say 'Nothing was posted' about the post, the warning stays", async () => {
    const s = await stuck("e5");
    expect((await sendAgain({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId, confirmed: true })).ok).toBe(true);
    li.postQueue.push({ status: 400, body: { status: 400, code: "INVALID_VALUE", message: "synthetic: refused" } });
    await p.publish.publishVariant(s.variantId);
    expect(await codes(s.variantId)).toEqual(["1:failed/confirmed_absent_by_user", expect.stringMatching(/^2:failed\//)]);
    expect((await p.variant(s.variantId)).status).toBe("failed");
    await expectLookNotForgotten(s, /does not accept this post/);
  });
});
