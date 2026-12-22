// M5a A5 (Postgres + FakeLinkedIn): the `check_needed` alert ("LinkedIn did not confirm your post; please check", design 5d, 6b).
// Written by the resolver when an `unknown` post of a platform nobody can look up has waited its minutes (LinkedIn: 5); deduped (ONE per stuck
// attempt however many rounds run); built at SEND time (no text, no secret stored in the row); closed without a message when the person settled the
// post first. Bluesky is never asked. Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { readAlertConfig, type AlertMessage } from "@/lib/alerts";
import { markLive, sendAgain } from "@/lib/check-by-hand";
import { LINKEDIN_HUMAN_CHECK_AFTER_MS } from "@/providers/linkedin-config";

const url = process.env.TEST_DATABASE_URL;
const GATE = LINKEDIN_HUMAN_CHECK_AFTER_MS;

describe.skipIf(!url)("A5: the check_needed alert (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let liConnection = "";
  let token = "";
  let n = 0;

  beforeAll(async () => {
    delete process.env.NTFY_TOPIC;
    process.env.DISCORD_WEBHOOK_URL = "http://127.0.0.1:9/api/webhooks/1/x";
    for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
    await li.start();
    process.env.LINKEDIN_BASE_URL = li.url;
    token = li.issueToken();
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId, userId: p.userId, platform: "linkedin",
      credentials: { accessToken: token, refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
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
    const text = `A5 alert ${label} ${++n}`;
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
  /** Every alert still pending in this workspace, built and "sent" by the real dispatcher (other tests' leftovers are closed first). */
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

  it("test 6: no alert before the waiting time (4 min 59 s), exactly ONE from 5 min on, however many resolver rounds run; the post is never sent again", async () => {
    const s = await stuck("gate");
    const posts = li.postCount;
    await age(s.attemptId, GATE - 2000);
    for (let i = 0; i < 3; i++) await p.resolve.resolveUnknownAttempts();
    expect(await checkAlerts(s.variantId)).toHaveLength(0);
    await age(s.attemptId, GATE + 1000);
    for (let i = 0; i < 6; i++) await p.resolve.resolveUnknownAttempts();
    const rows = await checkAlerts(s.variantId);
    expect(rows).toHaveLength(1); // one channel is configured in this test: ONE row for this stuck attempt
    expect(rows[0].dedupe_key).toBe(`check_needed:${s.variantId}:1:discord`);
    expect(rows[0].post_variant_id).toBe(s.variantId);
    expect(rows[0].connection_id).toBeNull();
    expect(li.postCount).toBe(posts); // asking the person sends nothing
    expect((await p.attempts(s.variantId))).toHaveLength(1);
    expect((await p.variant(s.variantId)).status).toBe("publishing");
  });

  it("the words: 'LinkedIn did not confirm your post; please check', built at send time from the rows; a name, not '@'; the post's own page as the link; no token anywhere", async () => {
    const s = await stuck("words");
    await age(s.attemptId, GATE + 1000);
    await p.resolve.resolveUnknownAttempts();
    const row = (await checkAlerts(s.variantId))[0];
    // nothing but ids and the dedupe key is stored: the text is built when it is sent
    expect(Object.keys(row).sort()).toEqual(["channel", "connection_id", "created_at", "dedupe_key", "id", "kind", "last_error", "next_try_at", "post_variant_id", "sent_at", "status", "tries", "workspace_id"]);
    const sent = (await dispatchAll()).filter((m) => m.body.includes(s.text));
    expect(sent).toHaveLength(1);
    expect(sent[0].title).toBe("LinkedIn did not confirm your post; please check");
    expect(sent[0].urgent).toBe(true);
    expect(sent[0].body).toContain(`"${s.text}" (to ${li.account.name})`);
    expect(sent[0].body).not.toContain("@");
    expect(sent[0].body).toContain("may or may not be live");
    expect(sent[0].body).toContain("Spectravo will not send it again by itself");
    expect(sent[0].body).toContain(`/posts/${s.postId}`);
    expect(sent[0].link).toContain(`/posts/${s.postId}`);
    expect(JSON.stringify([sent[0], row, await p.alertRows(s.variantId)])).not.toContain(token);
    expect(sent[0].body).not.toMatch(/token|401|oauth|secret|error code/i);
    expect((await p.alertRows(s.variantId)).find((a) => a.kind === "check_needed")?.status).toBe("sent");
  });

  it("a worker that died mid-call (attempt still `started`): the clock of the gate starts when the resolver marks it unknown, not when it started", async () => {
    const text = `A5 alert interrupted ${++n}`;
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
    await p.moveDraft(d.postId, { kind: "now" });
    const variantId = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, liConnection])).rows[0].id as string;
    await p.pool.query("update post_variants set status = 'publishing' where id = $1", [variantId]);
    const at = await p.pool.query(
      "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key, started_at) values ($1, $2, 1, $3, 'started', 'li-x', now() - interval '20 minutes') returning id",
      [p.workspaceId, variantId, `${variantId}:1`],
    );
    await p.resolve.resolveUnknownAttempts(); // marks it unknown NOW (finished_at = now): 0 minutes of waiting so far
    expect((await p.attempts(variantId))[0]).toMatchObject({ status: "unknown", error_code: "interrupted" });
    expect(await checkAlerts(variantId)).toHaveLength(0);
    await age(at.rows[0].id as string, GATE + 1000);
    await p.resolve.resolveUnknownAttempts();
    expect(await checkAlerts(variantId)).toHaveLength(1);
  });

  it("closed without a message when the person settled the post first (It is live): the row is `sent`, nothing is delivered, and the post page shows no 'undelivered alert'", async () => {
    const s = await stuck("settled-first");
    await age(s.attemptId, GATE + 1000);
    await p.resolve.resolveUnknownAttempts();
    expect(await checkAlerts(s.variantId)).toHaveLength(1);
    expect(await markLive({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId, link: "" })).toMatchObject({ ok: true });
    const sent = (await dispatchAll()).filter((m) => m.body.includes(s.text));
    expect(sent).toHaveLength(0);
    const row = (await checkAlerts(s.variantId))[0];
    expect(row.status).toBe("sent");
    expect(row.last_error).toContain("not needed any more");
  });

  it("a post lost AGAIN after a 'Send again' is a new stuck attempt: its own alert (attempt 2); the first one is not repeated", async () => {
    const s = await stuck("twice-stuck");
    await age(s.attemptId, GATE + 1000);
    await p.resolve.resolveUnknownAttempts();
    expect(await sendAgain({ workspaceId: p.workspaceId, variantId: s.variantId, attemptId: s.attemptId, confirmed: true })).toMatchObject({ ok: true });
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(s.variantId);
    const a2 = (await p.attempts(s.variantId))[1];
    expect(a2.status).toBe("unknown");
    await age(a2.id as string, GATE + 1000);
    for (let i = 0; i < 3; i++) await p.resolve.resolveUnknownAttempts();
    expect((await checkAlerts(s.variantId)).map((a) => a.dedupe_key).sort()).toEqual([`check_needed:${s.variantId}:1:discord`, `check_needed:${s.variantId}:2:discord`]);
  });

  it("Bluesky is never asked to check by hand (the resolver looks it up itself): an old unknown Bluesky attempt writes no check_needed", async () => {
    const d = await p.draft(`A5 bluesky ${++n}`, []);
    await p.moveDraft(d.postId, { kind: "now" });
    const variantId = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, p.connectionId])).rows[0].id as string;
    await p.pool.query("update post_variants set status = 'publishing' where id = $1", [variantId]);
    await p.pool.query(
      "insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key, started_at, finished_at) values ($1, $2, 1, $3, 'unknown', null, now() - interval '3 hours', now() - interval '3 hours')",
      [p.workspaceId, variantId, `${variantId}:1`],
    );
    await p.resolve.resolveUnknownAttempts(undefined, 3 * 3_600_000);
    expect(await checkAlerts(variantId)).toHaveLength(0);
  });
});
