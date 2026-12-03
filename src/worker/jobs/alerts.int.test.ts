import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FakeAlertEndpoint } from "@/test-support/fake-alert-endpoint";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";

// Alerts end to end: the outbox, the dispatcher, and BREAK-IT 7: a dead alert endpoint must not
// fail, block or repeat a post. Real Postgres + fake Bluesky + fake Discord, all over real HTTP.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("alerts (Postgres + fake Bluesky + fake Discord)", () => {
  let p: Pipeline;
  const hook = new FakeAlertEndpoint();
  const logged: string[] = [];

  beforeAll(async () => {
    for (const m of ["log", "error", "warn", "info"] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
    }
    await hook.start();
    process.env.DISCORD_WEBHOOK_URL = hook.webhookUrl;
    process.env.APP_BASE_URL = "https://spectravo.example.test";
    delete process.env.NTFY_TOPIC;
    p = await setupPipeline();
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.APP_BASE_URL;
    await p?.cleanup();
    await hook.stop();
  }, 60_000);

  /** Make every pending alert due now (skips the real waiting between tries). */
  const makeAlertsDue = () => p.pool.query("update alerts set next_try_at = now() where status = 'pending' and workspace_id = $1", [p.workspaceId]);
  const publishOne = async (text: string) => {
    const { variantId, postId } = await p.scheduled(text, -1000);
    await p.sweep.sweepDue();
    return { variantId, postId };
  };

  it("'it's live': a scheduled post goes out, and the user is told, with the real link and the Spectravo page", async () => {
    hook.behavior = "ok";
    hook.received = [];
    const { variantId, postId } = await publishOne("Good night, world. This one went out while I slept.");
    expect((await p.variant(variantId)).status).toBe("published");
    const rows = await p.alertRows(variantId);
    expect(rows.map((r) => [r.kind, r.channel, r.status])).toEqual([["live", "discord", "pending"]]);

    const s = await p.dispatch.dispatchAlerts();
    expect(s.sent).toBeGreaterThanOrEqual(1);
    expect((await p.alertRows(variantId))[0]).toMatchObject({ status: "sent", last_error: null });
    expect(hook.received).toHaveLength(1);
    const text = (hook.received[0].body as { content: string }).content;
    expect(text).toContain("Your post is live on Bluesky");
    expect(text).toContain("Good night, world");
    expect(text).toContain((await p.variant(variantId)).external_url);
    expect(text).toContain(`https://spectravo.example.test/posts/${postId}`);

    // sending again finds nothing to send: no duplicate pings
    await p.dispatch.dispatchAlerts();
    expect(hook.received).toHaveLength(1);
  });

  it("a failed post: the user is told what happened, once, with a link", async () => {
    hook.received = [];
    const { variantId, postId } = await p.scheduled("refused by bluesky", -1000);
    p.fake.createRecordBehavior = { status: 400, body: { error: "InvalidRequest", message: "Record text too long" } };
    await p.sweep.sweepDue();
    p.fake.createRecordBehavior = "ok";
    await p.dispatch.dispatchAlerts();
    expect(hook.received).toHaveLength(1);
    const text = (hook.received[0].body as { content: string }).content;
    expect(text).toContain("did not go out");
    expect(text).toContain("Nothing was posted");
    expect(text).toContain(`https://spectravo.example.test/posts/${postId}`);
    expect((await p.alertRows(variantId)).map((r) => r.kind)).toEqual(["failed"]);
  });

  it("a missed post: told it was NOT posted, with when it was due in the user's zone", async () => {
    hook.received = [];
    const { variantId } = await p.scheduled("slept through it", -45 * 60_000);
    await p.sweep.sweepDue();
    await p.sweep.sweepDue();
    expect((await p.alertRows(variantId)).map((r) => r.kind)).toEqual(["missed"]); // twice swept, one alert
    await p.dispatch.dispatchAlerts();
    const text = (hook.received.at(-1)!.body as { content: string }).content;
    expect(text).toContain("NOT posted");
    expect(text).toMatch(/UTC/);
  });

  describe("BREAK-IT 7: the alert endpoint is down, and the post still goes out exactly once", () => {
    for (const [name, behavior] of [
      ["answers HTTP 500", { status: 500 }],
      ["drops the connection", "drop"],
    ] as const) {
      it(`endpoint ${name}: post published once, alert kept and delivered LATER, once`, async () => {
        hook.received = [];
        hook.behavior = behavior;
        const before = p.createRecordCount();
        const { variantId } = await publishOne(`endpoint ${name}`);
        // the post is unaffected
        expect(p.createRecordCount() - before).toBe(1);
        expect((await p.variant(variantId)).status).toBe("published");
        expect(await p.attempts(variantId)).toHaveLength(1);

        // the dispatcher tries and fails, again and again; the post never moves
        for (let i = 0; i < 3; i++) {
          await makeAlertsDue();
          await p.dispatch.dispatchAlerts();
        }
        let [alert] = await p.alertRows(variantId);
        expect(alert.status).toBe("pending");
        expect(alert.tries).toBe(3);
        expect(alert.last_error).toMatch(/^(HTTP 500|network error)/);
        expect(alert.last_error).not.toContain(hook.secretToken);
        expect(alert.last_error).not.toContain("127.0.0.1");
        expect(p.createRecordCount() - before).toBe(1);
        expect(await p.attempts(variantId)).toHaveLength(1);

        // the endpoint comes back: the alert arrives once (requests it answered with an error were also recorded: start counting now)
        hook.received = [];
        hook.behavior = "ok";
        await makeAlertsDue();
        await p.dispatch.dispatchAlerts();
        [alert] = await p.alertRows(variantId);
        expect(alert).toMatchObject({ status: "sent", last_error: null });
        expect(hook.received.filter((r) => JSON.stringify(r.body).includes(`endpoint ${name}`))).toHaveLength(1);
        expect(p.createRecordCount() - before).toBe(1); // STILL one post on the platform
      });
    }

    it("an endpoint that never answers (12 s timeout): the dispatcher gives up that round; nothing else is affected", async () => {
      hook.behavior = "hang";
      const before = p.createRecordCount();
      const { variantId } = await publishOne("endpoint hangs");
      expect(p.createRecordCount() - before).toBe(1);
      const t0 = Date.now();
      await p.dispatch.dispatchAlerts();
      expect(Date.now() - t0).toBeGreaterThan(11_000);
      const [alert] = await p.alertRows(variantId);
      expect(alert).toMatchObject({ status: "pending", last_error: "timed out" });
      hook.behavior = "ok";
      await makeAlertsDue();
      await p.dispatch.dispatchAlerts();
      expect((await p.alertRows(variantId))[0].status).toBe("sent");
    }, 60_000);

    it("after 8 failed tries it gives up, keeps the reason, and the post is still fine", async () => {
      hook.behavior = { status: 503 };
      const { variantId } = await publishOne("endpoint dead for good");
      for (let i = 0; i < 9; i++) {
        await makeAlertsDue();
        await p.dispatch.dispatchAlerts();
      }
      const [alert] = await p.alertRows(variantId);
      expect(alert).toMatchObject({ status: "gave_up", tries: 8, last_error: "HTTP 503" });
      expect((await p.variant(variantId)).status).toBe("published");
      hook.behavior = "ok";
    });

    it("two dispatchers at the same time never send the same alert twice (lease)", async () => {
      hook.received = [];
      hook.behavior = "ok";
      const ids = [];
      for (let i = 0; i < 5; i++) ids.push((await publishOne(`lease ${i}`)).variantId);
      await Promise.all([p.dispatch.dispatchAlerts(), p.dispatch.dispatchAlerts(), p.dispatch.dispatchAlerts()]);
      await p.dispatch.dispatchAlerts();
      for (let i = 0; i < 5; i++) {
        expect(hook.received.filter((r) => JSON.stringify(r.body).includes(`lease ${i}`))).toHaveLength(1);
      }
    });
  });

  it("a post that says @everyone cannot ping a channel, and no secret appears in any alert, alert row or log line", async () => {
    hook.received = [];
    hook.behavior = "ok";
    const { variantId } = await publishOne("hello @everyone <@123456789012345678>");
    await p.dispatch.dispatchAlerts();
    const sent = hook.received.find((r) => JSON.stringify(r.body).includes("@everyone"))!;
    expect((sent.body as { allowed_mentions: unknown }).allowed_mentions).toEqual({ parse: [] });

    const everything = [
      logged.join("\n"),
      JSON.stringify(hook.received.map((r) => r.body)),
      JSON.stringify((await p.pool.query("select * from alerts where workspace_id = $1", [p.workspaceId])).rows),
      JSON.stringify(await p.attempts(variantId)),
    ].join("\n");
    for (const secret of [hook.secretToken, hook.webhookUrl, ...p.fake.issued, p.fake.appPassword, p.fake.mainPassword]) {
      expect(everything).not.toContain(secret);
    }
    expect(logged.length).toBeGreaterThan(0); // the worker really did log things
    expect(everything).not.toMatch(/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\./); // no JWT-shaped string anywhere
  });

  it("with NO channel configured, no alert rows are created at all and posting is unaffected", async () => {
    const saved = process.env.DISCORD_WEBHOOK_URL;
    delete process.env.DISCORD_WEBHOOK_URL;
    try {
      const { variantId } = await publishOne("silent mode");
      expect((await p.variant(variantId)).status).toBe("published");
      expect(await p.alertRows(variantId)).toHaveLength(0);
    } finally {
      process.env.DISCORD_WEBHOOK_URL = saved;
    }
  });

  it("deleting a post deletes its alerts too (nothing orphaned)", async () => {
    const { variantId, postId } = await publishOne("to be deleted");
    expect((await p.alertRows(variantId)).length).toBeGreaterThan(0);
    await p.pool.query("delete from posts where id = $1", [postId]);
    expect(await p.alertRows(variantId)).toHaveLength(0);
  });
});
