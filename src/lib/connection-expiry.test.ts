import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { expireConnection, isPausingPlatform } from "@/lib/connection-expiry";
import { resumePaused } from "@/lib/connection-resume";
import { buildAlertMessage } from "@/lib/alerts";
import { getProvider } from "@/providers";
import { HEALTH_EVERY_MS, PAUSED_MAX_AGE_DAYS } from "@/worker/jobs/health";
import type { Tx } from "@/worker/jobs/settle";

// M5a A3 (S-163): the pieces of expiry / pause / resume that need no database. The Postgres half is connection-expiry.int.test.ts,
// src/worker/jobs/pause-on-expiry.int.test.ts and src/lib/oauth/callback-resume.int.test.ts.

/** A client that answers from a script and remembers every statement. */
function scripted(answers: Array<{ rows?: unknown[]; rowCount?: number }>) {
  const seen: string[] = [];
  const client: Tx = {
    async query(text: string) {
      seen.push(text.replace(/\s+/g, " ").trim());
      const a = answers.shift() ?? { rows: [], rowCount: 0 };
      return { rows: a.rows ?? [], rowCount: a.rowCount ?? (a.rows?.length ?? 0) };
    },
  };
  return { client, seen };
}

describe("which platforms pause (the one gate)", () => {
  it("LinkedIn pauses; Bluesky, an unknown platform and no provider do not", () => {
    expect(isPausingPlatform("linkedin")).toBe(true);
    expect(isPausingPlatform("bluesky")).toBe(false);
    expect(isPausingPlatform("x")).toBe(false); // no X provider until M5b
    expect(isPausingPlatform("threads")).toBe(false);
    expect(isPausingPlatform("")).toBe(false);
  });
  it("what the provider says is what counts: a provider that asks for it pauses, a mistyped value never does", () => {
    const li = getProvider("linkedin")!;
    expect(isPausingPlatform("linkedin", () => ({ ...li, capabilities: { ...li.capabilities, pausesOnExpiry: false } }))).toBe(false);
    expect(isPausingPlatform("linkedin", () => ({ ...li, capabilities: { ...li.capabilities, pausesOnExpiry: "yes" as unknown as boolean } }))).toBe(false);
    expect(isPausingPlatform("linkedin", () => null)).toBe(false);
  });
});

describe("expireConnection: one compare-and-set decides, nothing else runs unless it won", () => {
  it("when the login is no longer active (someone else expired it, or it was reconnected) it stops after ONE statement: no pause, no alert", async () => {
    const { client, seen } = scripted([{ rows: [], rowCount: 0 }]);
    const r = await expireConnection(client, { workspaceId: "w", connectionId: "c", reason: "token_expired" });
    expect(r).toEqual({ flipped: false, paused: 0 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/update connections set status = 'expired'.*where id = \$1 and workspace_id = \$2 and status = 'active'/);
  });
  it("when it wins: the login is flipped, ONLY its `scheduled` posts are paused (retry time cleared), then the alert, in that order", async () => {
    const { client, seen } = scripted([{ rows: [{ hard_expires_at: new Date("2026-12-20T10:00:00Z") }], rowCount: 1 }, { rows: [{ id: "v1" }, { id: "v2" }] }, { rows: [] }]);
    const prev = process.env.DISCORD_WEBHOOK_URL;
    process.env.DISCORD_WEBHOOK_URL = "http://127.0.0.1:9/api/webhooks/1/x";
    try {
      const r = await expireConnection(client, { workspaceId: "w", connectionId: "c", reason: "token_rejected" });
      expect(r).toEqual({ flipped: true, paused: 2 });
    } finally {
      if (prev === undefined) delete process.env.DISCORD_WEBHOOK_URL;
      else process.env.DISCORD_WEBHOOK_URL = prev;
    }
    expect(seen[1]).toMatch(/update post_variants set status = 'paused', retry_at = null.*status = 'scheduled'/);
    expect(seen[2]).toMatch(/insert into alerts \(workspace_id, connection_id, kind, channel, dedupe_key\)/);
  });
  it("the health job's rule rides in the same UPDATE as the flip (a reconnect that landed a moment earlier makes it a no-op)", async () => {
    const { client, seen } = scripted([{ rows: [], rowCount: 0 }]);
    await expireConnection(client, { workspaceId: "w", connectionId: "c", reason: "token_expired", onlyIfEndDatePassed: true });
    expect(seen[0]).toContain("hard_expires_at <= now()");
  });
});

describe("resumePaused: judged by the post's own time, with the sweeper's own rule", () => {
  it("asks for the late ones first with the grace in seconds, then moves ONLY `paused` rows of this login back to scheduled", async () => {
    const { client, seen } = scripted([{ rows: [] }, { rows: [] }]);
    const r = await resumePaused(client, { workspaceId: "w", connectionId: "c" });
    expect(r).toEqual({ resumed: 0, missed: 0 });
    expect(seen[0]).toMatch(/set status = 'missed'.*status = 'paused' and \(coalesce\(retry_at, scheduled_at\) < now\(\) - make_interval/);
    expect(seen[1]).toMatch(/set status = 'scheduled'.*attempts_at_schedule.*v\.status = 'paused'/);
  });
  it("asks for the queue only when there is something to schedule, and a queue that cannot be reached does not stop the resume", async () => {
    let asked = 0;
    const none = scripted([{ rows: [] }, { rows: [] }]);
    await resumePaused(none.client, { workspaceId: "w", connectionId: "c", getBoss: async () => { asked++; throw new Error("down"); } });
    expect(asked).toBe(0);
    const some = scripted([{ rows: [] }, { rows: [{ id: "v1", in_future: false, scheduled_at: new Date() }] }]);
    const r = await resumePaused(some.client, { workspaceId: "w", connectionId: "c", getBoss: async () => { asked++; throw new Error("down"); } });
    expect(asked).toBe(1);
    expect(r).toEqual({ resumed: 1, missed: 0 });
  });
});

describe("the worker runs the health job every 5 minutes, next to the sweeper", () => {
  it("5 minutes, 7 days", () => {
    expect(HEALTH_EVERY_MS).toBe(300_000);
    expect(PAUSED_MAX_AGE_DAYS).toBe(7);
  });
  it("src/worker/index.ts starts it, stops it and waits for it on shutdown", () => {
    const src = readFileSync("src/worker/index.ts", "utf8");
    expect(src).toMatch(/const health = every\([^)]*HEALTH_EVERY_MS, \(\) => runHealth\(\)\)/);
    expect(src).toContain("health.start();");
    expect(src).toContain("health.stop();");
    expect(src).toContain("health.idle()");
  });
});

describe("the account alert, in words", () => {
  const base = { kind: "connection_expired" as const, platformName: "LinkedIn", accountLabel: "Fake Poster", postBody: "", scheduledAt: null, timeZone: null, externalUrl: null, errorMessage: null, attemptsMade: 0, profileUrl: null, statusUrl: "http://x/connect/linkedin", graceMinutes: 15, humanOnly: true };
  it("says how many posts are paused: 0, 1, many; and the original sentence when no count is given", () => {
    expect(buildAlertMessage({ ...base, pausedCount: 0 }).body).toContain("No posts were waiting for LinkedIn. Reconnect to post there again");
    expect(buildAlertMessage({ ...base, pausedCount: 1 }).body).toContain("1 post that was waiting for LinkedIn is paused, not lost. Reconnect to resume it");
    expect(buildAlertMessage({ ...base, pausedCount: 3 }).body).toContain("3 posts that were waiting for LinkedIn are paused, not lost. Reconnect to resume them");
    expect(buildAlertMessage(base).body).toContain("Posts that were waiting for LinkedIn are paused, not lost. Reconnect to resume them: http://x/connect/linkedin");
  });
  it("a display name has no '@' (humanOnly); a handle keeps it (Bluesky never gets this alert, but its words are the old ones)", () => {
    expect(buildAlertMessage({ ...base, pausedCount: 1 }).body).toContain("login for Fake Poster no longer works");
    expect(buildAlertMessage({ ...base, humanOnly: false, accountLabel: "alice.test" }).body).toContain("login for @alice.test no longer works");
  });
  it("is plain: no 'failed', no 'retry', no token words; the title names the platform; it is urgent and links to the connect page", () => {
    const m = buildAlertMessage({ ...base, pausedCount: 2 });
    expect(m.title).toBe("Your LinkedIn login ended");
    expect(`${m.title} ${m.body}`).not.toMatch(/failed|retry|try again|token|oauth|401/i);
    expect(m.urgent).toBe(true);
    expect(m.link).toBe("http://x/connect/linkedin");
  });
});
