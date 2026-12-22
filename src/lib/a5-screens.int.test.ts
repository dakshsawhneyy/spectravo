// M5a A5 (Postgres + FakeLinkedIn): what the post page, /week and the composer READ for a post that only a person can settle.
// Real rows (a real worker run that loses the answer) -> the real loaders (loadPostView, loadWeek, getDraft) -> the page's own reading (shownOfTab) and
// the week row (toWeekRow). The loaders decide the gate by the DATABASE clock: the test moves that clock by changing the attempt's timestamps.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { letMeEdit, markLive } from "@/lib/check-by-hand";
import { loadPostView } from "@/lib/post-view";
import { loadWeek } from "@/lib/week-load";
import { shownOfTab } from "@/lib/tab-shown";
import { toWeekRow } from "@/lib/week-view";
import { getDraft } from "@/lib/drafts";
import { toWire } from "@/lib/composer-wire";
import { modelFromDraft } from "@/lib/composer-model";
import { statusWord, connectionChip, STATUS_WORDS } from "@/lib/composer-v3";
import { bannerTabOf } from "@/lib/schedule-messages";
import { LINKEDIN_HUMAN_CHECK_AFTER_MS } from "@/providers/linkedin-config";

const url = process.env.TEST_DATABASE_URL;
const GATE = LINKEDIN_HUMAN_CHECK_AFTER_MS;
const DAY = 86_400_000;

describe.skipIf(!url)("A5: the screens read the right things (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let liConnection = "";
  let n = 0;

  beforeAll(async () => {
    delete process.env.NTFY_TOPIC;
    delete process.env.DISCORD_WEBHOOK_URL;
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
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    delete process.env.LINKEDIN_BASE_URL;
    await li.stop();
    await p?.cleanup();
  }, 60_000);

  async function stuck(label: string, opts: { bluesky?: boolean } = {}) {
    const text = `A5 screen ${label} ${++n}`;
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: opts.bluesky === true }]);
    const r = await p.moveDraft(d.postId, { kind: "now" });
    if (!r.ok) throw new Error(JSON.stringify(r));
    const variantId = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, liConnection])).rows[0].id as string;
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(variantId);
    const a = await p.attempts(variantId);
    return { variantId, postId: d.postId, text, attemptId: a[0].id as string };
  }
  const age = (attemptId: string, ms: number) =>
    p.pool.query("update publish_attempts set started_at = now() - make_interval(secs => $2::double precision), finished_at = now() - make_interval(secs => $3::double precision) where id = $1", [attemptId, (ms + 1000) / 1000, ms / 1000]);
  const tabOf = async (s: { postId: string; variantId: string }) => (await loadPostView(p.workspaceId, s.postId))!.tabs.find((t) => t.variantId === s.variantId)!;

  it("the gate: closed with the minutes left, then open from the provider's waiting time (the database's clock), and the screen is bound to THE attempt", async () => {
    const s = await stuck("gate");
    let t = await tabOf(s);
    expect(t.humanCheck).toMatchObject({ attemptId: s.attemptId, afterMs: GATE, open: false, canEdit: true });
    expect(t.humanCheck!.minutesLeft).toBe(5);
    await age(s.attemptId, 2 * 60_000 + 10_000);
    t = await tabOf(s);
    expect(t.humanCheck).toMatchObject({ open: false, minutesLeft: 3 });
    await age(s.attemptId, GATE - 500);
    expect((await tabOf(s)).humanCheck).toMatchObject({ open: false, minutesLeft: 1 });
    await age(s.attemptId, GATE + 500);
    expect((await tabOf(s)).humanCheck).toMatchObject({ open: true, minutesLeft: 0 });
  });

  it("the page words for the stuck tab: 'Not sure yet', the stored sentence, and nothing about checking, refreshing or 'Sending now'; /week says the same and points to the post", async () => {
    const s = await stuck("words");
    const t = await tabOf(s);
    const shown = shownOfTab(t, 15);
    expect(shown).toMatchObject({ state: "unknown", label: "Not sure yet", inFlight: false, humanCheck: true });
    expect(shown.detail).toContain("may or may not be live");
    expect(shown.detail).not.toMatch(/checking|updates by itself|Sending now|until it says Live or Failed/i);
    const wk = await loadWeek(p.workspaceId, { start: new Date(Date.now() - 7 * DAY), end: new Date(Date.now() + 7 * DAY), isCurrent: true });
    const row = toWeekRow(wk.rows.find((r) => r.variantId === s.variantId)!, { timeZone: "UTC", now: new Date(), graceMinutes: 15, maxAttempts: 4 });
    expect(row).toMatchObject({ state: "unknown", label: "Not sure yet", when: "Not confirmed by LinkedIn", openHref: `/posts/${s.postId}` });
    expect(row.detail).toBe(`${shown.detail} Open the post and tell Spectravo what you found.`);
  });

  it("a Bluesky tab with an unknown attempt gets NO check-by-hand screen (the worker looks it up itself)", async () => {
    const d = await p.draft(`A5 bsky ${++n}`, []);
    await p.moveDraft(d.postId, { kind: "now" });
    const v = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, p.connectionId])).rows[0].id as string;
    await p.pool.query("update post_variants set status = 'publishing' where id = $1", [v]);
    await p.pool.query("insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key, finished_at) values ($1, $2, 1, $3, 'unknown', 'k', now() - interval '2 hours')", [p.workspaceId, v, `${v}:1`]);
    const t = (await loadPostView(p.workspaceId, d.postId))!.tabs.find((x) => x.variantId === v)!;
    expect(t.humanCheck).toBeNull();
    expect(shownOfTab(t, 15)).toMatchObject({ state: "unknown", inFlight: true });
    expect(shownOfTab(t, 15).humanCheck).toBeUndefined();
  });

  it("after 'It is live': 'Live, confirmed by you' on the page and on /week (never 'confirmed by LinkedIn'), the link only if it was a post link", async () => {
    const s = await stuck("confirmed");
    await markLive({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId, link: "https://www.linkedin.com/posts/abc-activity-1" });
    const t = await tabOf(s);
    expect(t).toMatchObject({ status: "published", confirmedByYou: true, humanCheck: null, externalUrl: "https://www.linkedin.com/posts/abc-activity-1" });
    const shown = shownOfTab(t, 15);
    expect(shown).toMatchObject({ state: "live", label: "Live, confirmed by you", link: "https://www.linkedin.com/posts/abc-activity-1" });
    expect(shown.detail).toBe("Your post is live on LinkedIn. This is confirmed by you: Spectravo could not check it with LinkedIn.");
    expect(shown.detail).not.toMatch(/confirmed by LinkedIn/i);
    const wk = await loadWeek(p.workspaceId, { start: new Date(Date.now() - 7 * DAY), end: new Date(Date.now() + 7 * DAY), isCurrent: true });
    const row = toWeekRow(wk.rows.find((r) => r.variantId === s.variantId)!, { timeZone: "UTC", now: new Date(), graceMinutes: 15, maxAttempts: 4 });
    expect(row).toMatchObject({ state: "live", label: "Live, confirmed by you", platformLink: { href: "https://www.linkedin.com/posts/abc-activity-1", text: "See it on LinkedIn" } });
    // a normal LinkedIn success is still plain "Live"
    const plain = await p.pool.query("select 1 from post_variants where id = $1 and external_post_id like 'manual:%'", [s.variantId]);
    expect(plain.rowCount).toBe(1);
  });

  it("'Let me edit': the Failed tab says what happened and offers its words for editing (wordsEditable); a normal Failed tab does not", async () => {
    const s = await stuck("editable");
    await age(s.attemptId, GATE + 1000);
    expect((await tabOf(s)).wordsEditable).toBe(false); // still unknown
    await letMeEdit({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId });
    const t = await tabOf(s);
    expect(t).toMatchObject({ status: "failed", wordsEditable: true, lastAttemptCode: "confirmed_absent_by_user", frozen: false });
    const shown = shownOfTab(t, 15);
    expect(shown).toMatchObject({ state: "failed", label: "Failed" });
    expect(shown.detail).toBe("You looked on LinkedIn and did not see this post. It can still show up later, and Spectravo cannot check LinkedIn for you.");
    expect(shown).toMatchObject({ lookedNotSeen: true });
    // an ordinary failure is not editable by this screen
    const f = await stuck("plain-failed");
    await p.pool.query("update publish_attempts set status = 'failed', error_code = 'rate_limited' where id = $1", [f.attemptId]);
    await p.pool.query("update post_variants set status = 'failed' where id = $1", [f.variantId]);
    expect((await tabOf(f)).wordsEditable).toBe(false);
  });

  it("6d: another attempt that may still be live makes canEdit false (the screen says why instead of offering it)", async () => {
    const s = await stuck("cannot-edit");
    await p.pool.query("insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code, finished_at) values ($1, $2, 0, $3, 'failed', 'x_not_seen', now())", [p.workspaceId, s.variantId, `${s.variantId}:0`]);
    expect((await tabOf(s)).humanCheck).toMatchObject({ canEdit: false });
  });

  it("the composer: a stuck LinkedIn tab is 'Not sure yet' (not 'Sending now'); a tab really being sent still says 'Sending now'; Bluesky is untouched", async () => {
    const s = await stuck("chip");
    const draft = (await getDraft(p.workspaceId, { postId: s.postId }))!;
    const li = draft.tabs.find((t) => t.platform === "linkedin")!;
    expect(li).toMatchObject({ status: "publishing", unsure: true });
    const wire = toWire(draft);
    expect(wire.tabs.find((t) => t.platform === "linkedin")).toMatchObject({ unsure: true });
    expect(wire.tabs.filter((t) => t.platform !== "linkedin").every((t) => !("unsure" in t))).toBe(true);
    const model = modelFromDraft(wire, { bluesky: true, x: false, linkedin: true, threads: false });
    expect(model.tabs.linkedin.unsure).toBe(true);
    const chip = connectionChip(model, { bluesky: { label: "x", active: true }, x: null, linkedin: { label: "n", active: true }, threads: null }, "linkedin", STATUS_WORDS);
    expect(chip.text).toBe("Not sure yet");
    expect(statusWord({ status: "publishing" })).toBe("Sending now");
    expect(statusWord({ status: "publishing", unsure: false })).toBe("Sending now");
    expect(statusWord({ status: "published", unsure: true })).toBe("Already live"); // the flag only matters while publishing
    expect(statusWord({ status: "failed" })).toBe("Failed");
  });

  it("a refused click on a STUCK tab names its platform (?pl=), and a refusal for a tab really in flight is unchanged (no platforms key)", async () => {
    const s = await stuck("cancel-pl");
    const c = await p.schedule.cancelVariant({ workspaceId: p.workspaceId, variantId: s.variantId });
    expect(c).toMatchObject({ ok: false, code: "already_sending", platforms: ["linkedin"] });
    const m = await p.reschedule({ workspaceId: p.workspaceId, variantId: s.variantId, at: { kind: "now" } });
    expect(m).toMatchObject({ ok: false, code: "already_sending", platforms: ["linkedin"] });
    // really in flight (attempt started): exactly the old object
    const f = await stuck("cancel-inflight");
    await p.pool.query("update publish_attempts set status = 'started', finished_at = null where id = $1", [f.attemptId]);
    const c2 = await p.schedule.cancelVariant({ workspaceId: p.workspaceId, variantId: f.variantId });
    expect(c2).toEqual({ ok: false, code: "already_sending", message: expect.stringContaining("being sent to LinkedIn right now") });
  });

  it("the banner of a refused click names the tab that was clicked, also when another tab of the post is really in flight", async () => {
    const s = await stuck("mixed", { bluesky: true });
    // the Bluesky tab of this post is really being sent right now (attempt started)
    const bsky = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, s.postId, p.connectionId])).rows[0].id as string;
    await p.pool.query("update post_variants set status = 'publishing' where id = $1", [bsky]);
    await p.pool.query("insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key) values ($1, $2, 1, $3, 'started', 'k')", [p.workspaceId, bsky, `${bsky}:1`]);
    const tabs = (await loadPostView(p.workspaceId, s.postId))!.tabs;
    // no platform in the link: the page's best reading is the tab really in flight (as before)
    expect(bannerTabOf(tabs)).toEqual({ platform: "bluesky", stuckUnknown: false });
    // the click on the STUCK LinkedIn tab carries ?pl=linkedin
    expect(bannerTabOf(tabs, "linkedin")).toEqual({ platform: "linkedin", stuckUnknown: true });
    // and on the Bluesky tab
    expect(bannerTabOf(tabs, "bluesky")).toEqual({ platform: "bluesky", stuckUnknown: false });
  });
});
