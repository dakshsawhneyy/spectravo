// S-174 L2 (Skeptic S-170): a `check_needed` alert ("please check LinkedIn") that was written for attempt N must NOT be delivered once attempt N is no longer
// the post's newest `unknown` attempt: the person pressed "Send again" (the new try is queued, in flight, or lost again). The old words ("do not post it
// again until you have looked") would contradict the page. Checked when the alert is SENT, not only when it is written.
// Postgres + FakeLinkedIn; nothing real. Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { readAlertConfig, type AlertMessage } from "@/lib/alerts";
import { sendAgain } from "@/lib/check-by-hand";
import { getProvider } from "@/providers";
import type { Provider } from "@/providers/types";
import { LINKEDIN_HUMAN_CHECK_AFTER_MS } from "@/providers/linkedin-config";

const url = process.env.TEST_DATABASE_URL;
const GATE = LINKEDIN_HUMAN_CHECK_AFTER_MS;

describe.skipIf(!url)("L2: a check_needed alert for an attempt that was resent is not delivered (Postgres + FakeLinkedIn)", () => {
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
    const text = `L2 ${label} ${++n}`;
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
    await p.moveDraft(d.postId, { kind: "now" });
    const variantId = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, liConnection])).rows[0].id as string;
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(variantId);
    const a = await p.attempts(variantId);
    return { variantId, postId: d.postId, text, attemptId: a[0].id as string };
  }
  const age = (attemptId: string, ms: number) =>
    p.pool.query("update publish_attempts set started_at = now() - make_interval(secs => $2::double precision), finished_at = now() - make_interval(secs => $3::double precision) where id = $1", [attemptId, (ms + 1000) / 1000, ms / 1000]);
  const checkAlerts = async (variantId: string) => (await p.alertRows(variantId)).filter((a) => a.kind === "check_needed");
  /** Everything still pending in this workspace, built and "sent" by the real dispatcher (other tests' leftovers are closed first). */
  async function dispatchAll(): Promise<AlertMessage[]> {
    await p.pool.query("update alerts set status = 'sent' where workspace_id <> $1 and status = 'pending'", [p.workspaceId]);
    const got: AlertMessage[] = [];
    let round;
    let rounds = 0;
    do {
      round = await p.dispatch.dispatchAlerts(async (_c, m) => { got.push(m); return { ok: true }; }, readAlertConfig());
      rounds++;
    } while ((round.sent > 0 || round.retrying > 0) && rounds < 10);
    return got;
  }
  const holdingProvider = (entered: () => void, gate: Promise<void>) => (platform: string): Provider | null => {
    const real = getProvider(platform);
    if (!real || platform !== "linkedin") return real;
    return { ...real, publish: async (input) => { entered(); await gate; return real.publish(input); } };
  };

  it("Send again, and the new try is IN FLIGHT: the alert written for attempt 1 is closed without a message", async () => {
    const s = await stuck("in-flight");
    await age(s.attemptId, GATE + 1000);
    await p.resolve.resolveUnknownAttempts();
    expect(await checkAlerts(s.variantId)).toHaveLength(1);
    expect(await sendAgain({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId, confirmed: true })).toMatchObject({ ok: true });
    // the worker has claimed the new try and is inside the call to LinkedIn (variant `publishing`, attempt 2 `started`)
    let entered!: () => void;
    const inside = new Promise<void>((r) => { entered = r; });
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const running = p.publish.publishVariant(s.variantId, holdingProvider(entered, gate));
    await inside;
    expect((await p.variant(s.variantId)).status).toBe("publishing");
    expect((await p.attempts(s.variantId))[1]).toMatchObject({ attempt_number: 2, status: "started" });
    const sent = (await dispatchAll()).filter((m) => m.body.includes(s.text));
    expect(sent).toHaveLength(0);
    const row = (await checkAlerts(s.variantId))[0];
    expect(row.status).toBe("sent");
    expect(row.last_error).toContain("not needed any more");
    release();
    await running;
    expect((await p.variant(s.variantId)).status).toBe("published");
  });

  it("Send again, and the new try is LOST AGAIN: the old alert is not delivered; the new stuck attempt gets its OWN alert after its own waiting time", async () => {
    const s = await stuck("lost-again");
    await age(s.attemptId, GATE + 1000);
    await p.resolve.resolveUnknownAttempts();
    expect(await sendAgain({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId, confirmed: true })).toMatchObject({ ok: true });
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(s.variantId);
    const a2 = (await p.attempts(s.variantId))[1];
    expect(a2).toMatchObject({ attempt_number: 2, status: "unknown" });
    expect((await p.variant(s.variantId)).status).toBe("publishing"); // the post is stuck again: the variant is `publishing`, so the OLD check alone would let attempt 1's alert out
    // attempt 1's alert is still pending; attempt 2 has not waited its minutes: nothing is delivered
    expect((await dispatchAll()).filter((m) => m.body.includes(s.text))).toHaveLength(0);
    expect((await checkAlerts(s.variantId)).map((r) => [r.dedupe_key, r.status])).toEqual([[`check_needed:${s.variantId}:1:discord`, "sent"]]);
    // attempt 2 waits its minutes: ITS alert is the one that is delivered
    await age(a2.id as string, GATE + 1000);
    await p.resolve.resolveUnknownAttempts();
    const sent = (await dispatchAll()).filter((m) => m.body.includes(s.text));
    expect(sent).toHaveLength(1);
    expect((await checkAlerts(s.variantId)).map((r) => r.dedupe_key).sort()).toEqual([`check_needed:${s.variantId}:1:discord`, `check_needed:${s.variantId}:2:discord`]);
  });

  it("each half of the rule on its own: an alert for an attempt that is NOT the newest, and one for an attempt that is not `unknown`, are both closed", async () => {
    // (a) attempt 1 is unknown AND attempt 2 exists (newer): the alert for attempt 1 must not go
    const a = await stuck("half-newest");
    await age(a.attemptId, GATE + 1000);
    await p.resolve.resolveUnknownAttempts();
    await p.pool.query("insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, error_code, finished_at) values ($1, $2, 2, $3, 'failed', 'rate_limited', now())", [p.workspaceId, a.variantId, `${a.variantId}:2`]);
    expect((await p.attempts(a.variantId)).map((x) => x.status)).toEqual(["unknown", "failed"]);
    expect((await dispatchAll()).filter((m) => m.body.includes(a.text))).toHaveLength(0);
    // (b) attempt 1 is the newest but is not `unknown` any more while the post is still `publishing`: closed too
    const b = await stuck("half-status");
    await age(b.attemptId, GATE + 1000);
    await p.resolve.resolveUnknownAttempts();
    await p.pool.query("update publish_attempts set status = 'started' where id = $1", [b.attemptId]);
    expect((await dispatchAll()).filter((m) => m.body.includes(b.text))).toHaveLength(0);
  });

  it("control: the alert for the attempt that IS the newest unknown one is still delivered, once", async () => {
    const s = await stuck("control");
    await age(s.attemptId, GATE + 1000);
    await p.resolve.resolveUnknownAttempts();
    const sent = (await dispatchAll()).filter((m) => m.body.includes(s.text));
    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe("LinkedIn did not confirm your post; please check");
  });
});
