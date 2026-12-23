// M5a A6, design section 10 rows 7, 8 and 10, WHOLE STACK. The clicks of the human check ("send it again", "it is live", "let me edit") are tested
// to the second in check-by-hand.int.test.ts, but there the test process plays the worker too (it calls publishVariant itself). Here a REAL worker
// process (real pg-boss queue, sweeper, resolver, alert loop) runs the whole time, so the question "does ANYTHING send again that should not" is
// answered by the thing that really sends: FakeLinkedIn counts every POST.
//   row 7  double click on "send it again" = one resend; "it is live" in one tab then "send again" in another = refused, nothing changes
//   row 8  "send it again" (and "let me edit") before 5 minutes is refused by the server, and the running worker stays quiet
//   row 10 the words cannot be edited while `unknown`; they can after "let me edit" and the new words go out once; while `paused` (see the note
//          at the paused test: the product has no edit path for a paused tab, the design row says "allowed": finding in the S-255 report)
// Skipped when TEST_DATABASE_URL is not set (CI sets it). Nothing reaches LinkedIn: FakeLinkedIn is on 127.0.0.1.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupStack, type Stack } from "@/test-support/linkedin-stack";
import { letMeEdit, markLive, sendAgain, editTabText } from "@/lib/check-by-hand";
import { cancelVariant } from "@/lib/schedule";
import { FROZEN_SQL } from "@/lib/move-to-scheduled";

const url = process.env.TEST_DATABASE_URL;
const BASE = "http://127.0.0.1:3000";
// The design number (section 6b: the person may act after 5 minutes), written out on purpose: a test that imports the constant would move with it.
const GATE = 5 * 60_000;

describe.skipIf(!url)("A6 rows 7, 8, 10: the human check's clicks with a REAL worker running (Postgres + pg-boss + FakeLinkedIn)", () => {
  let s: Stack;
  let p: Stack["p"];
  beforeAll(async () => {
    s = await setupStack();
    p = s.p;
    const w = s.worker(); // stays up for the whole file: its sweeper, resolver and queue are the "anything that could send again"
    await w.waitFor(/worker: started/);
    // the paused test reconnects through the real start action and the real callback route (the only path that runs resumePaused); the keys are the fake app's
    const apps = await import("@/lib/platform-apps");
    await apps.saveAppKeys({ workspaceId: p.workspaceId, platform: "linkedin", clientId: s.li.clientId, clientSecret: s.li.clientSecret, redirectUri: `${BASE}/api/oauth/linkedin/callback` });
  }, 120_000);
  afterAll(async () => {
    await s?.cleanup();
  }, 90_000);

  type Stuck = { variantId: string; postId: string; attemptId: string; text: string };
  /** A LinkedIn post whose answer was lost, through the real worker: attempt 1 `unknown`, variant `publishing`, exactly 1 POST. */
  async function stuck(label: string): Promise<Stuck> {
    const text = `A6 ${label} ${s.tag()}`;
    const { postId, variantId } = await s.postNow(text);
    const before = s.li.postCount;
    s.li.postQueue.push("store-then-500");
    await s.until("the attempt is unknown", async () => (await p.attempts(variantId)).at(-1)?.status === "unknown");
    expect(s.li.postCount - before).toBe(1);
    return { variantId, postId, text, attemptId: (await p.attempts(variantId))[0].id as string };
  }
  /** The person presses Reconnect and comes back from LinkedIn: the real start, FakeLinkedIn's consent, the real callback route (which resumes the paused posts). */
  async function reconnect(): Promise<string | null> {
    const start = await import("@/lib/oauth/start");
    const route = await import("@/lib/oauth/callback-route");
    const st = await start.startOAuth({ userId: p.userId, workspaceId: p.workspaceId, platform: "linkedin", pageOrigin: BASE }, { appBaseUrl: BASE, env: {} });
    if (!st.ok) throw new Error(`start refused: ${st.code}`);
    const { code, state } = s.li.consent(st.url);
    const res = await route.callbackResponse(new Request(`${BASE}/api/oauth/linkedin/callback?${new URLSearchParams({ code, state }).toString()}`), "linkedin", {
      getUser: async () => ({ userId: p.userId, workspaceId: p.workspaceId }),
    });
    return res.headers.get("location");
  }
  const pass = (x: Stuck, extra: Record<string, unknown> = {}) => ({ workspaceId: p.workspaceId, variantId: x.variantId, attemptId: x.attemptId, ...extra });
  const jobCount = async (variantId: string) => (await p.jobs(variantId)).length;
  const snapshot = async (x: Stuck) => {
    const v = await p.variant(x.variantId);
    const a = await p.attempts(x.variantId);
    return JSON.stringify({ status: v.status, retry: v.retry_at, ext: v.external_post_id, body: v.body, attempts: a.map((r) => [r.attempt_number, r.status, r.error_code]), jobs: await jobCount(x.variantId) });
  };

  it("row 7: three clicks on 'send it again' at the same moment: ONE resend by the real worker (2 POSTs in all: the lost one and one more), then nothing, ever", async () => {
    const x = await stuck("dbl-again");
    await s.age(x.attemptId, GATE + 1000);
    const posts = s.li.postCount;
    // every click holds the attempt for 300 ms right before its compare-and-set, so three clicks really overlap (without the row lock they would
    // all pass the first look and two would lose the set); with it they line up and the later ones find the work done
    const hold = { beforeCas: async () => void (await s.sleep(300)) };
    const r = await Promise.all([1, 2, 3].map(() => sendAgain({ ...pass(x), confirmed: true, testHooks: hold })));
    expect(r.every((k) => k.ok)).toBe(true);
    expect(r.filter((k) => k.ok && !k.alreadyDone)).toHaveLength(1);
    await s.until("the worker published the resend", async () => (await p.variant(x.variantId)).status === "published");
    await s.sleep(6000); // a duplicate job, or the sweeper, would show itself now
    expect(s.li.postCount - posts).toBe(1);
    expect(s.posts(x.text)).toBe(2); // the one LinkedIn stored when its answer was lost, plus exactly one resend
    expect((await p.attempts(x.variantId)).map((a) => a.status)).toEqual(["failed", "succeeded"]);
    expect(await jobCount(x.variantId)).toBe(2); // the original + exactly one new
  }, 120_000);

  it("row 7: 'it is live' in one tab, then 'send again' from the other (older) tab is refused, and the running worker sends nothing", async () => {
    const x = await stuck("live-then-again");
    await s.age(x.attemptId, GATE + 1000);
    expect(await markLive({ ...pass(x), link: "" })).toMatchObject({ ok: true });
    const snap = await snapshot(x);
    const posts = s.li.postCount;
    expect(await sendAgain({ ...pass(x), confirmed: true })).toMatchObject({ ok: false, code: "check_changed" });
    expect(await letMeEdit(pass(x))).toMatchObject({ ok: false, code: "check_changed" });
    await s.sleep(6000);
    expect(await snapshot(x)).toBe(snap);
    expect(s.li.postCount).toBe(posts);
    expect((await p.variant(x.variantId)).status).toBe("published");
    expect(await jobCount(x.variantId)).toBe(1);
  }, 120_000);

  it("row 8: 'send it again' and 'let me edit' at 0 s, 1 min and 4 min 59 s are refused by the SERVER (forged requests); the running worker stays quiet: still 1 POST, still unknown, no job", async () => {
    const x = await stuck("early");
    const before = await snapshot(x);
    const posts = s.li.postCount;
    for (const ageMs of [0, 60_000, GATE - 1500]) {
      await s.age(x.attemptId, ageMs);
      expect(await sendAgain({ ...pass(x), confirmed: true }), `send again at ${ageMs}`).toMatchObject({ ok: false, code: "check_too_early" });
      expect(await letMeEdit(pass(x)), `let me edit at ${ageMs}`).toMatchObject({ ok: false, code: "check_too_early" });
    }
    await s.age(x.attemptId, 0);
    await s.sleep(6000);
    expect(await snapshot(x)).toBe(before);
    expect(s.li.postCount).toBe(posts);
    expect(s.posts(x.text)).toBe(1);
    expect(await jobCount(x.variantId)).toBe(1);
  }, 120_000);

  it("row 10: while `unknown` the words cannot be edited and nothing can be scheduled; after 'let me edit' they can, and the new words go out exactly once (the real worker), the old words never again", async () => {
    const x = await stuck("edit-words");
    const seen = await p.seenFor(x.variantId);
    const posts = s.li.postCount;
    expect(await editTabText({ workspaceId: p.workspaceId, variantId: x.variantId, seenRevision: seen.revision, seenText: x.text, newText: "new words while unknown" })).toMatchObject({ ok: false, code: "check_cannot_edit" });
    const tooSoon = await p.reschedule({ workspaceId: p.workspaceId, variantId: x.variantId, at: { kind: "now" }, seen });
    expect(tooSoon.ok).toBe(false);
    await s.sleep(5000);
    expect((await p.variant(x.variantId)).body).toBe(x.text);
    expect((await p.variant(x.variantId)).status).toBe("publishing");
    expect(s.li.postCount).toBe(posts); // the worker was running the whole time and sent nothing

    await s.age(x.attemptId, GATE + 1000);
    expect(await letMeEdit(pass(x))).toMatchObject({ ok: true });
    const fresh = await p.seenFor(x.variantId);
    const newText = `${x.text} edited`;
    expect(await editTabText({ workspaceId: p.workspaceId, variantId: x.variantId, seenRevision: fresh.revision, seenText: x.text, newText })).toMatchObject({ ok: true, code: "check_edited" });
    expect(s.li.postCount).toBe(posts); // editing sends nothing
    expect((await p.reschedule({ workspaceId: p.workspaceId, variantId: x.variantId, at: { kind: "now" } })).ok).toBe(true);
    await s.until("the worker published the new words", async () => (await p.variant(x.variantId)).status === "published");
    await s.sleep(5000);
    expect(s.li.postCount - posts).toBe(1);
    expect(s.sentFor(newText)).toBe(1);
    expect(s.posts(newText)).toBe(1);
    expect(s.posts(x.text)).toBe(1); // the lost one only: the old words were not sent again
  }, 120_000);

  // NOTE (finding F1 of the S-255 report). Design row 10 says "Edit while `paused`: allowed, then resume sends the new text once". In the code a paused
  // tab is NOT frozen (no attempt that may be live), but no entry point edits it: `moveToScheduled` (variant scope) starts only from scheduled |
  // cancelled | missed | failed, and `editTabText` only from `failed`. A paused tab can be CANCELLED (schedule.ts). This test pins what is true today
  // and fails if somebody changes it by accident; whether row 10's second half should become a feature is the Orchestrator's / Daksh's call.
  it("row 10 (paused): the login's end date passes, the real health job pauses the post with ZERO requests; the paused words are not frozen, the editing entry points refuse with a plain sentence and change nothing, Cancel works, and after the reconnect (through the real callback) a paused sibling is brought back and the cancelled post is not, so nothing is sent", async () => {
    const { postId, variantId } = await s.postDue(`A6 paused edit ${s.tag()}`, 3 * 3_600_000);
    const sibling = await s.postDue(`A6 paused sibling ${s.tag()}`, 3 * 3_600_000); // stays paused: the control that proves the reconnect really ran resumePaused
    const text = (await p.variant(variantId)).body as string;
    const requestsBefore = s.li.requests.length;
    await p.pool.query("update connections set hard_expires_at = now() - interval '1 minute' where id = $1", [s.liConnection]);
    let reconnected = false;
    try {
      const w = s.worker(); // its first health round runs at start
      await w.waitFor(/worker: started/);
      await s.until("the health job paused the post", async () => (await p.variant(variantId)).status === "paused" && (await p.variant(sibling.variantId)).status === "paused");
      expect(s.li.requests.length).toBe(requestsBefore); // zero requests to LinkedIn
      const frozen = await p.pool.query(`select ${FROZEN_SQL} as frozen from post_variants v where v.id = $1`, [variantId]);
      expect(frozen.rows[0].frozen).toBe(false); // nothing that may be live exists: the words are not frozen

      const seen = await p.seenFor(variantId);
      const r = await p.reschedule({ workspaceId: p.workspaceId, variantId, at: { kind: "now" }, seen });
      expect(r).toMatchObject({ ok: false, code: "not_changeable" });
      expect((r as { message: string }).message).toContain("paused");
      expect(await editTabText({ workspaceId: p.workspaceId, variantId, seenRevision: seen.revision, seenText: text, newText: "other words" })).toMatchObject({ ok: false, code: "check_cannot_edit" });
      expect((await p.variant(variantId)).body).toBe(text);
      expect((await p.variant(variantId)).status).toBe("paused");

      expect(await cancelVariant({ workspaceId: p.workspaceId, variantId })).toMatchObject({ ok: true });
      expect((await p.variant(variantId)).status).toBe("cancelled");

      // the reconnect (same account) goes through the real callback, so resumePaused really runs: the paused sibling comes back with a job, the cancelled post does not
      const jobsBefore = { sibling: await jobCount(sibling.variantId), cancelled: await jobCount(variantId) };
      expect(await reconnect()).toBe("/connect/linkedin?done=1");
      reconnected = true;
      expect((await p.variant(sibling.variantId)).status).toBe("scheduled"); // without this line the test cannot tell a reconnect that ran resumePaused from one that did nothing
      expect(await jobCount(sibling.variantId)).toBe(jobsBefore.sibling + 1); // resumePaused queued ONE new job for it
      expect(await jobCount(variantId)).toBe(jobsBefore.cancelled); // and none for the cancelled one
    } finally {
      if (!reconnected) await s.login(); // the test failed before the reconnect: still put the shared login back for the rest of this file
    }
    await s.sleep(3000);
    expect((await p.variant(variantId)).status).toBe("cancelled"); // a cancelled post is not brought back by the reconnect
    expect(s.sentFor(text)).toBe(0);
    expect(postId).toBeTruthy();
    expect(await cancelVariant({ workspaceId: p.workspaceId, variantId: sibling.variantId })).toMatchObject({ ok: true }); // tidy: nothing of this test stays queued
  }, 120_000);
});
