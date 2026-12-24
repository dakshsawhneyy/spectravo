// S-174 F1 (Skeptic S-170): after "It is not there: let me edit" the screens must NOT say "Nothing was posted". The person looked once, at minute 5; the post can
// still show up late on LinkedIn, and Spectravo cannot check. Every screen that prints the sentence is read here from real rows (Postgres + FakeLinkedIn):
// the post page and /week are rendered by the REAL page functions; the alert is built by the real dispatcher; the export is the real export.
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
// S-178 M1: the shared page frame may hold ASYNC server components (A4's expiry banner reads the database); the synchronous renderer used below cannot wait for
// them ("A component suspended while responding to synchronous input"). The frame is not what these tests read, so it is replaced the way A4's and main's page tests do.
vi.mock("@/components/sv/sv-shell", () => ({
  SvShell: ({ children }: { children: ReactNode }) => createElement("div", { "data-testid": "shell" }, children),
  whoIs: (email: string) => ({ name: email, initials: "T" }),
}));

import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { readAlertConfig, enqueueAlerts, type AlertMessage } from "@/lib/alerts";
import { letMeEdit } from "@/lib/check-by-hand";
import { collectExport } from "@/lib/export";
import { LINKEDIN_HUMAN_CHECK_AFTER_MS } from "@/providers/linkedin-config";
import PostStatusPage from "@/app/posts/[id]/page";
import WeekPage from "@/app/week/page";

const url = process.env.TEST_DATABASE_URL;
const GATE = LINKEDIN_HUMAN_CHECK_AFTER_MS;
const DAY = 86_400_000;
const NOTHING = /Nothing was posted/i;
/** The two facts a person needs (S-174 F1): it can still show up later, and Spectravo cannot check. */
const TRUE_WORDS = ["did not see this post", "can still show up later", "Spectravo cannot check LinkedIn for you"];
const WARNING = "you will have the same post twice";
const WAIT = "wait 10 minutes";

describe.skipIf(!url)("F1: after 'Let me edit' no screen says 'Nothing was posted' (Postgres + FakeLinkedIn)", () => {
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
    signedIn = { userId: p.userId, workspaceId: p.workspaceId, email: "f1@example.test" };
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    delete process.env.LINKEDIN_BASE_URL;
    delete process.env.DISCORD_WEBHOOK_URL;
    await li.stop();
    await p?.cleanup();
  }, 60_000);

  /** A LinkedIn post whose answer was lost, 5+ minutes ago, that the person then settled with "It is not there: let me edit". */
  async function edited(label: string) {
    const text = `F1 ${label} ${++n}`;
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
    return { variantId, postId: d.postId, text, attemptId };
  }
  const tabCard = (html: string) => /<article[^>]*data-testid="tab-linkedin"[\s\S]*?<\/article>/.exec(html)?.[0] ?? "";
  const byTestId = (html: string, id: string) => new RegExp(`<[^>]*data-testid="${id}"[^>]*>([\\s\\S]*?)</(?:p|form|section|li)>`).exec(html)?.[1] ?? "";
  const flat = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  async function postPage(postId: string, m?: string) {
    return renderToStaticMarkup(await PostStatusPage({ params: Promise.resolve({ id: postId }), searchParams: Promise.resolve(m ? { m, pl: "linkedin" } : {}) }));
  }

  it("the POST PAGE: says what is true, never 'Nothing was posted', and the double-post warning sits above BOTH buttons that send it again, in the words form, and in the banner", async () => {
    const s = await edited("page");
    const card = tabCard(await postPage(s.postId, "checked_edit"));
    expect(card).toContain('data-testid="tab-linkedin"');
    const text = flat(card);
    for (const w of TRUE_WORDS) expect(text, w).toContain(w);
    expect(text).not.toMatch(NOTHING);
    // the warning right where the person presses "Post it now" / "Schedule it" (one note above both forms), with the 10-minute advice
    const again = flat(byTestId(card, "post-again-note"));
    expect(again).toContain(WARNING);
    expect(again).toContain(WAIT);
    const at = (needle: string) => card.indexOf(needle);
    expect(at('data-testid="post-again-note"')).toBeGreaterThan(-1);
    expect(at('data-testid="post-again-note"')).toBeLessThan(at(">Post it now<"));
    expect(at('data-testid="post-again-note"')).toBeLessThan(at(">Schedule it<"));
    // the words form (the person edits, then presses Post it now) carries it too
    const editNote = flat(byTestId(card, "edit-words-note"));
    expect(editNote).toContain(WARNING);
    expect(editNote).toContain(WAIT);
    // the banner right after "Let me edit" (the whole page, not only the card)
    const page = flat(await postPage(s.postId, "checked_edit"));
    expect(page).toContain("Nothing was sent. The post is back to Failed");
    expect(page).toMatch(/Nothing was sent\. The post is back to Failed[^.]*\. If the first one shows up on LinkedIn later, you will have the same post twice\./);
    const saved = flat(await postPage(s.postId, "check_edited"));
    expect(saved).toContain("If the first one shows up on LinkedIn later, you will have the same post twice.");
  });

  it("an ordinary Failed tab (not settled by a person) keeps its own sentence and gets no such note", async () => {
    const s = await edited("ordinary");
    await p.pool.query("update publish_attempts set error_code = 'rate_limited', error_message = 'LinkedIn is busy. Nothing was posted.' where id = $1", [s.attemptId]);
    const card = tabCard(await postPage(s.postId));
    expect(flat(card)).toContain("LinkedIn is busy. Nothing was posted.");
    expect(card).not.toContain("post-again-note");
  });

  it("the stored sentence of an OLD row (written before this fix) is not shown: the screens say the same true thing from the attempt's code", async () => {
    const s = await edited("old-row");
    await p.pool.query("update publish_attempts set error_message = 'You looked on LinkedIn and the post was not there. Nothing was posted.' where id = $1", [s.attemptId]);
    const text = flat(tabCard(await postPage(s.postId)));
    expect(text).not.toMatch(NOTHING);
    expect(text).toContain("can still show up later");
  });

  it("/week: the row, the section line and the top line say it can still show up; the proven-failed line does NOT count this post and does not claim 'Nothing was posted' for it", async () => {
    const s = await edited("week");
    const html = renderToStaticMarkup(await WeekPage({ searchParams: Promise.resolve({ view: "list" }) }));
    const mine = new RegExp(`<li[^>]*data-testid="week-row"[\\s\\S]*?${s.text}[\\s\\S]*?</li>`).exec(html)?.[0] ?? "";
    expect(mine).toContain(s.text);
    const row = flat(mine);
    for (const w of TRUE_WORDS) expect(row, w).toContain(w);
    expect(row).not.toMatch(NOTHING);
    const failedSection = /<section[^>]*data-testid="week-failed"[\s\S]*?<\/section>/.exec(html)?.[0] ?? "";
    const sectionLine = /<p class="sec-sub">([\s\S]*?)<\/p>/.exec(failedSection)?.[1] ?? "";
    expect(flat(sectionLine)).not.toMatch(NOTHING);
    expect(flat(sectionLine)).toContain("you looked for the post and did not see it");
    // the top line: its own sentence; no 'needs-you' line for it (that one ends "Nothing was posted for it")
    const looked = flat(byTestId(html, "looked-not-seen"));
    expect(looked).toContain("you looked and did not see");
    expect(looked).toContain("can still show up later");
    expect(looked).toContain("Spectravo cannot check");
    expect(looked).not.toMatch(NOTHING);
    // the proven-failed line counts ONLY the ordinary failed post of this workspace ("ordinary" test above), never a post a person looked for
    expect(flat(byTestId(html, "needs-you"))).toContain("1 post failed. Nothing was posted for it.");
    expect(looked.trim()).toMatch(/^\d+ posts: you looked/);
  });

  it("the ALERT built by the real dispatcher for such a post says the same, never 'Nothing was posted'", async () => {
    const s = await edited("alert");
    await p.pool.query("update alerts set status = 'sent' where status = 'pending'");
    await enqueueAlerts(p.pool, { workspaceId: p.workspaceId, variantId: s.variantId, kind: "failed", discriminator: "f1" }, readAlertConfig());
    const got: AlertMessage[] = [];
    await p.dispatch.dispatchAlerts(async (_c, m) => { got.push(m); return { ok: true }; }, readAlertConfig());
    const m = got.find((x) => x.body.includes(s.text));
    expect(m).toBeTruthy();
    for (const w of TRUE_WORDS) expect(m!.body, w).toContain(w);
    expect(m!.body).not.toMatch(NOTHING);
    // an OLD stored sentence is not what the alert quotes either
    await p.pool.query("update publish_attempts set error_message = 'You looked on LinkedIn and the post was not there. Nothing was posted.' where id = $1", [s.attemptId]);
    await enqueueAlerts(p.pool, { workspaceId: p.workspaceId, variantId: s.variantId, kind: "failed", discriminator: "f1b" }, readAlertConfig());
    const got2: AlertMessage[] = [];
    await p.dispatch.dispatchAlerts(async (_c, mm) => { got2.push(mm); return { ok: true }; }, readAlertConfig());
    expect(got2.find((x) => x.body.includes(s.text))!.body).not.toMatch(NOTHING);
  });

  it("the EXPORT (JSON and the attempts CSV) holds the true sentence, not 'Nothing was posted'", async () => {
    const s = await edited("export");
    const who = { workspaceId: p.workspaceId, userId: p.userId };
    const json = await collectExport(who, { format: "json" });
    const mine = JSON.stringify(JSON.parse(json).posts.find((x: { text: string }) => x.text === s.text));
    expect(mine).toContain("can still show up later");
    expect(mine).not.toMatch(NOTHING);
    const csv = await collectExport(who, { format: "csv", table: "attempts" });
    const line = csv.split("\r\n").find((l) => l.includes(s.variantId));
    expect(line).toContain("can still show up later");
    expect(line).not.toMatch(NOTHING);
  });
});
