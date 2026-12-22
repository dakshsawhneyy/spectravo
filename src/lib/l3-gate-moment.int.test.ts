// S-174 L3 (Skeptic S-170): the words of the gate must say what the SERVER measures, and ONE test pins that moment for the server, the page and the alert.
// The server (sendAgain, letMeEdit), the post page and the resolver's check_needed alert all count the waiting time from `coalesce(finished_at, started_at)`:
// the moment Spectravo stopped waiting for LinkedIn's answer. For a normal lost answer that is up to the 12 s timeout after the send; for a worker that died
// (`interrupted`) it is when the resolver noticed, minutes after the send. The old words said "5 minutes after Spectravo sent it": not true in that case.
// (Skeptic mutant Z2 = measuring the server gate from `started_at` survived: the old tests put started_at only 1 s before finished_at.)
// Postgres + FakeLinkedIn. Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { letMeEdit, sendAgain } from "@/lib/check-by-hand";
import { CHECK_MESSAGES, checkByHandWords } from "@/lib/check-by-hand-words";
import { loadPostView } from "@/lib/post-view";
import { LINKEDIN_HUMAN_CHECK_AFTER_MS } from "@/providers/linkedin-config";

const url = process.env.TEST_DATABASE_URL;
const GATE = LINKEDIN_HUMAN_CHECK_AFTER_MS;

describe("L3: the words of the gate say 'after Spectravo stopped waiting for the answer', not 'after it sent it'", () => {
  it("the gate note names the moment the server measures, and never 'after Spectravo sent it'", () => {
    for (const [name, mins] of [["LinkedIn", 5], ["X", 15]] as const) {
      const w = checkByHandWords(name, { afterMinutes: mins, minutesLeft: 3 });
      expect(w.gateNote).toContain(`opens ${mins} minutes after Spectravo stopped waiting for ${name}'s answer (in about 3 minutes).`);
      expect(w.gateNote).not.toMatch(/after Spectravo sent it/);
    }
    expect(checkByHandWords("LinkedIn", { afterMinutes: 1, minutesLeft: 1 }).gateNote).toContain("opens 1 minute after Spectravo stopped waiting for LinkedIn's answer");
  });
  it("the 'too early' banner says the same moment", () => {
    expect(CHECK_MESSAGES.check_too_early).toContain("a few minutes after it stopped waiting for the answer");
    expect(CHECK_MESSAGES.check_too_early).not.toMatch(/after it sent/);
  });
});

describe.skipIf(!url)("L3: one moment for the server, the page and the alert (Postgres + FakeLinkedIn)", () => {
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
      tokenExpiresAt: new Date(Date.now() + 5_184_000_000), hardExpiresAt: new Date(Date.now() + 5_184_000_000), scopes: "openid profile w_member_social", refreshTokenOptional: true,
    });
    if (!saved.ok) throw new Error(`connection not saved: ${saved.reason}`);
    liConnection = saved.connectionId;
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.LINKEDIN_BASE_URL;
    await li.stop();
    await p?.cleanup();
  }, 60_000);

  async function stuck(label: string) {
    const text = `L3 ${label} ${++n}`;
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
    await p.moveDraft(d.postId, { kind: "now" });
    const variantId = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, liConnection])).rows[0].id as string;
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(variantId);
    const a = await p.attempts(variantId);
    return { variantId, postId: d.postId, text, attemptId: a[0].id as string };
  }
  /** The call STARTED `sentAgoMs` ago and the answer was LOST `lostAgoMs` ago (a worker that died: the resolver only noticed later). */
  const setTimes = (attemptId: string, sentAgoMs: number, lostAgoMs: number) =>
    p.pool.query("update publish_attempts set started_at = now() - make_interval(secs => $2::double precision), finished_at = now() - make_interval(secs => $3::double precision) where id = $1", [attemptId, sentAgoMs / 1000, lostAgoMs / 1000]);
  const tabOf = async (s: { postId: string; variantId: string }) => (await loadPostView(p.workspaceId, s.postId))!.tabs.find((t) => t.variantId === s.variantId)!;
  const checkAlerts = async (variantId: string) => (await p.alertRows(variantId)).filter((a) => a.kind === "check_needed");

  it("sent 20 minutes ago, answer lost 1 minute ago: the server refuses both 'not there' clicks, the page keeps them closed, the resolver writes no alert; at 5 minutes after the loss all three agree", async () => {
    const s = await stuck("moment");
    await setTimes(s.attemptId, 20 * 60_000, 60_000);
    // the server (compare with the old reading from started_at: 20 minutes would be open)
    const again = await sendAgain({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId, confirmed: true });
    expect(again).toMatchObject({ ok: false, code: "check_too_early" });
    expect(await letMeEdit({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId })).toMatchObject({ ok: false, code: "check_too_early" });
    // the page
    expect((await tabOf(s)).humanCheck).toMatchObject({ open: false, minutesLeft: 4 });
    // the alert
    for (let i = 0; i < 3; i++) await p.resolve.resolveUnknownAttempts();
    expect(await checkAlerts(s.variantId)).toHaveLength(0);
    // nothing changed
    expect((await p.variant(s.variantId)).status).toBe("publishing");
    expect(await p.attempts(s.variantId)).toHaveLength(1);

    // 5 minutes (and 1 second) after the LOSS: the same instant opens all three
    await setTimes(s.attemptId, 20 * 60_000, GATE + 1000);
    expect((await tabOf(s)).humanCheck).toMatchObject({ open: true, minutesLeft: 0 });
    await p.resolve.resolveUnknownAttempts();
    expect(await checkAlerts(s.variantId)).toHaveLength(1);
    expect(await sendAgain({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId, confirmed: true })).toMatchObject({ ok: true });
  });

  it("the other direction: sent a few seconds ago but the answer was lost 5 minutes ago still opens (the moment is the loss)", async () => {
    const s = await stuck("moment-open");
    await setTimes(s.attemptId, GATE + 13_000, GATE + 1000);
    expect((await tabOf(s)).humanCheck).toMatchObject({ open: true });
    expect(await letMeEdit({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId })).toMatchObject({ ok: true });
  });
});
