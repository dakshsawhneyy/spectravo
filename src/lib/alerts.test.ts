import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeAlertEndpoint } from "@/test-support/fake-alert-endpoint";
import { ProviderTimeoutError } from "@/lib/provider-http";
import {
  buildAlertMessage,
  configuredChannels,
  describeSendError,
  excerpt,
  readAlertConfig,
  scrub,
  sendToChannel,
  type AlertConfig,
  type AlertContext,
} from "./alerts";
import { MAX_ATTEMPTS, RETRY_DELAYS_MS, retryDelayMs } from "./retry-policy";
import { dueWithinGraceSql, missedGraceSeconds, missedSql } from "./schedule-policy";

const ctx = (over: Partial<AlertContext> = {}): AlertContext => ({
  kind: "live",
  platformName: "Bluesky",
  accountLabel: "daksh.bsky.social",
  postBody: "Day 7 of building Spectravo: the scheduler survived me kill -9ing it.",
  scheduledAt: new Date("2026-12-04T16:30:00Z"),
  timeZone: "Asia/Kolkata",
  externalUrl: "https://bsky.app/profile/daksh.bsky.social/post/3kabc",
  errorMessage: null,
  attemptsMade: 1,
  profileUrl: "https://bsky.app/profile/daksh.bsky.social",
  statusUrl: "http://localhost:3000/posts/abc",
  graceMinutes: 15,
  ...over,
});

describe("alert configuration (environment only)", () => {
  it("nothing set -> no channel, default link base", () => {
    const c = readAlertConfig({});
    expect(configuredChannels(c)).toEqual([]);
    expect(c.appBaseUrl).toBe("http://localhost:3000");
  });
  it("Discord needs https (or loopback); a plain http webhook on the internet is ignored", () => {
    expect(configuredChannels(readAlertConfig({ DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/1/abc" }))).toEqual(["discord"]);
    expect(configuredChannels(readAlertConfig({ DISCORD_WEBHOOK_URL: "http://discord.com/api/webhooks/1/abc" }))).toEqual([]);
    expect(configuredChannels(readAlertConfig({ DISCORD_WEBHOOK_URL: "http://127.0.0.1:9/hook" }))).toEqual(["discord"]);
    expect(configuredChannels(readAlertConfig({ DISCORD_WEBHOOK_URL: "not a url" }))).toEqual([]);
  });
  it("ntfy: a topic is enough (ntfy.sh), the topic must be a simple name", () => {
    const c = readAlertConfig({ NTFY_TOPIC: "daksh-spectravo-9f3" });
    expect(c.ntfy).toEqual({ baseUrl: "https://ntfy.sh", topic: "daksh-spectravo-9f3", token: null });
    expect(readAlertConfig({ NTFY_TOPIC: "bad topic/../x" }).ntfy).toBeNull();
    expect(readAlertConfig({ NTFY_TOPIC: "ok", NTFY_URL: "http://ntfy.example.com" }).ntfy).toBeNull();
    expect(readAlertConfig({ NTFY_TOPIC: "ok", NTFY_URL: "https://ntfy.example.com/", NTFY_TOKEN: " tk_123 " }).ntfy).toEqual({
      baseUrl: "https://ntfy.example.com",
      topic: "ok",
      token: "tk_123",
    });
  });
  it("both channels at once", () => {
    const c = readAlertConfig({ DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/1/abc", NTFY_TOPIC: "t1" });
    expect(configuredChannels(c)).toEqual(["discord", "ntfy"]);
  });
  it("APP_BASE_URL is used for links, trailing slash removed; garbage falls back", () => {
    expect(readAlertConfig({ APP_BASE_URL: "https://spectravo.example.com/" }).appBaseUrl).toBe("https://spectravo.example.com");
    expect(readAlertConfig({ APP_BASE_URL: "javascript:alert(1)" }).appBaseUrl).toBe("http://localhost:3000");
  });
});

describe("what the alerts say", () => {
  it("live: says it is live, quotes the post, links the real post and the Spectravo page", () => {
    const m = buildAlertMessage(ctx());
    expect(m.title).toBe("Your post is live on Bluesky");
    expect(m.body).toContain("Day 7 of building Spectravo");
    expect(m.body).toContain("https://bsky.app/profile/daksh.bsky.social/post/3kabc");
    expect(m.body).toContain("http://localhost:3000/posts/abc");
    expect(m.link).toBe("https://bsky.app/profile/daksh.bsky.social/post/3kabc");
    expect(m.urgent).toBe(false);
  });
  it("failed: what happened, in the stored plain sentence, how many tries, where to go", () => {
    const m = buildAlertMessage(
      ctx({ kind: "failed", errorMessage: "Bluesky is rate-limiting us right now. Nothing was posted. Try again in a few minutes.", attemptsMade: 4, externalUrl: null }),
    );
    expect(m.title).toMatch(/did not go out/);
    expect(m.body).toContain("What happened: Bluesky is rate-limiting us right now. Nothing was posted.");
    expect(m.body).toContain("tried 4 times");
    expect(m.body).toContain("http://localhost:3000/posts/abc");
    expect(m.urgent).toBe(true);
  });
  it("missed: says it was NOT posted, when it was scheduled in the user's zone, and what to do", () => {
    const m = buildAlertMessage(ctx({ kind: "missed", externalUrl: null }));
    expect(m.title).toMatch(/NOT posted/);
    expect(m.body).toContain("22:00"); // 16:30 UTC = 22:00 IST
    expect(m.body).toContain("Asia/Kolkata");
    expect(m.body).toMatch(/within 15 minutes/);
    expect(m.body).toMatch(/Post it now or pick a new time/);
  });
  it("unknown_stuck: tells the user to look, not to repost, and links the profile", () => {
    const m = buildAlertMessage(ctx({ kind: "unknown_stuck", externalUrl: null }));
    expect(m.body).toMatch(/may or may not be live/);
    expect(m.body).toMatch(/Do not post it again/);
    expect(m.link).toBe("https://bsky.app/profile/daksh.bsky.social");
  });
  it("long posts are shortened", () => {
    expect(excerpt("x".repeat(500)).length).toBeLessThanOrEqual(100);
    expect(excerpt("  a \n\n b  ")).toBe("a b");
  });
});

describe("no secrets in alert text or errors", () => {
  const cfg: AlertConfig = {
    discordUrl: "https://discord.com/api/webhooks/123/SeCrEtWeBhOoKtOkEn",
    ntfy: { baseUrl: "https://ntfy.sh", topic: "my-private-topic", token: "tk_supersecret" },
    appBaseUrl: "http://localhost:3000",
  };
  it("scrubs login tokens, webhook URLs, bearer headers and every configured secret", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJkaWQ6cGxjOnh5eiJ9.c2lnbmF0dXJl";
    const dirty = `token ${jwt} hook https://discord.com/api/webhooks/123/SeCrEtWeBhOoKtOkEn auth Bearer abcdefghijkl1234 topic my-private-topic key tk_supersecret`;
    const clean = scrub(dirty, cfg);
    for (const secret of [jwt, "SeCrEtWeBhOoKtOkEn", "abcdefghijkl1234", "my-private-topic", "tk_supersecret"]) {
      expect(clean).not.toContain(secret);
    }
    expect(clean).toContain("[hidden]");
  });
  it("a delivery error is reduced to a status or a fixed phrase: never the URL, which holds the webhook token", () => {
    const timeout = new ProviderTimeoutError("https://discord.com/api/webhooks/123/SeCrEtWeBhOoKtOkEn", 12000);
    expect(timeout.message).toContain("SeCrEtWeBhOoKtOkEn"); // the raw error DOES contain it...
    expect(describeSendError(timeout)).toBe("timed out"); // ...what we keep does not
    const refused = Object.assign(new Error("connect ECONNREFUSED 1.2.3.4:443 https://discord.com/api/webhooks/123/SeCrEtWeBhOoKtOkEn"), {
      cause: { code: "ECONNREFUSED" },
    });
    expect(describeSendError(refused)).toBe("network error (ECONNREFUSED)");
    expect(describeSendError(new Error("anything https://x/SeCrEtWeBhOoKtOkEn"))).toBe("network error");
    expect(describeSendError(null)).toBe("network error");
  });
});

describe("sending over real HTTP", () => {
  const hook = new FakeAlertEndpoint();
  beforeAll(() => hook.start());
  afterAll(() => hook.stop());
  const message = { title: "T", body: "hello @everyone and <@123456>", link: "http://localhost:3000/posts/abc", urgent: true };

  it("Discord: JSON message, mentions disabled, under the 2000-character limit", async () => {
    hook.received = [];
    const cfg: AlertConfig = { discordUrl: hook.webhookUrl, ntfy: null, appBaseUrl: "http://localhost:3000" };
    const r = await sendToChannel("discord", { ...message, body: `${message.body} ${"y".repeat(5000)}` }, cfg);
    expect(r).toEqual({ ok: true });
    expect(hook.received).toHaveLength(1);
    const body = hook.received[0].body as { username: string; content: string; allowed_mentions: { parse: unknown[] } };
    expect(body.allowed_mentions).toEqual({ parse: [] }); // "@everyone" inside a post pings nobody
    expect(body.content.length).toBeLessThanOrEqual(1900);
    expect(body.content.startsWith("**T**")).toBe(true);
    expect(hook.received[0].path).toBe(`/api/webhooks/123456789/${hook.secretToken}`);
  });

  it("ntfy: JSON publish with topic, title, priority, click link, and the access token as a header", async () => {
    hook.received = [];
    const cfg: AlertConfig = { discordUrl: null, ntfy: { baseUrl: hook.url, topic: "my-topic", token: "tk_abc123" }, appBaseUrl: "http://localhost:3000" };
    expect(await sendToChannel("ntfy", message, cfg)).toEqual({ ok: true });
    const got = hook.received[0];
    expect(got.body).toMatchObject({ topic: "my-topic", title: "T", priority: 4, click: "http://localhost:3000/posts/abc" });
    expect(got.headers.authorization).toBe("Bearer tk_abc123");
  });

  it("an endpoint that answers an error: ok:false with only the status", async () => {
    hook.behavior = { status: 500 };
    const cfg: AlertConfig = { discordUrl: hook.webhookUrl, ntfy: null, appBaseUrl: "http://localhost:3000" };
    const r = await sendToChannel("discord", message, cfg);
    expect(r).toEqual({ ok: false, error: "HTTP 500" });
    hook.behavior = { status: 302 }; // redirects are never followed (providerFetch)
    expect(await sendToChannel("discord", message, cfg)).toEqual({ ok: false, error: "HTTP 302" });
    hook.behavior = "ok";
  });

  it("an endpoint that is down or drops the connection: ok:false, no URL in the reason", async () => {
    const cfg: AlertConfig = { discordUrl: hook.webhookUrl, ntfy: null, appBaseUrl: "http://localhost:3000" };
    hook.behavior = "drop";
    const dropped = await sendToChannel("discord", message, cfg);
    hook.behavior = "ok";
    expect(dropped.ok).toBe(false);
    const nobody = await sendToChannel("discord", message, { ...cfg, discordUrl: `http://127.0.0.1:1/api/webhooks/1/${hook.secretToken}` });
    expect(nobody.ok).toBe(false);
    for (const r of [dropped, nobody]) {
      expect(JSON.stringify(r)).not.toContain(hook.secretToken);
      expect(JSON.stringify(r)).not.toContain("127.0.0.1");
    }
  });

  it("a channel that is not configured is a clean failure, not a crash", async () => {
    expect(await sendToChannel("discord", message, { discordUrl: null, ntfy: null, appBaseUrl: "http://x" })).toEqual({ ok: false, error: "channel not configured" });
  });
});

describe("retry policy", () => {
  it("waits 1, 5, 15 minutes, then stops at 4 attempts", () => {
    expect(RETRY_DELAYS_MS).toEqual([60_000, 300_000, 900_000]);
    expect(MAX_ATTEMPTS).toBe(4);
    expect(retryDelayMs(1)).toBe(60_000);
    expect(retryDelayMs(2)).toBe(300_000);
    expect(retryDelayMs(3)).toBe(900_000);
    expect(retryDelayMs(4)).toBeNull();
    expect(retryDelayMs(9)).toBeNull();
  });
  it("maxAttempts = 1 switches automatic retry off", () => {
    expect(retryDelayMs(1, 1)).toBeNull();
  });
});

describe("missed-grace setting", () => {
  it("default 15 minutes; MISSED_GRACE_MINUTES overrides; nonsense falls back instead of disabling publishing", () => {
    expect(missedGraceSeconds({})).toBe(900);
    expect(missedGraceSeconds({ MISSED_GRACE_MINUTES: "30" })).toBe(1800);
    for (const bad of ["fifteen", "-3", "0", "", "99999"]) expect(missedGraceSeconds({ MISSED_GRACE_MINUTES: bad })).toBe(900);
  });
  it("'due within grace' and 'missed' are exact complements (one SQL fragment each, same column)", () => {
    expect(dueWithinGraceSql("$1", "v.")).toContain("coalesce(v.retry_at, v.scheduled_at)");
    expect(missedSql("$1", "v.")).toContain("coalesce(v.retry_at, v.scheduled_at)");
  });
});

// S-159 F1: the 1-hour alert for a platform nobody can look up. "Spectravo has been checking" would be false, the account label is a display
// name (no "@"), and we store no handle and have no verified address for "my posts", so the only link is Spectravo's own page.
describe("S-159 F1: unknown_stuck for a human-only platform", () => {
  const li = (over: Partial<AlertContext> = {}) =>
    ctx({ kind: "unknown_stuck", externalUrl: null, platformName: "LinkedIn", accountLabel: "Fake Poster", profileUrl: null, humanOnly: true, ...over });
  it("says LinkedIn cannot be looked up, tells the person where to look, has no '@' and no 'checking', and links Spectravo's page", () => {
    const m = buildAlertMessage(li());
    expect(m.title).toBe("Please check LinkedIn: Spectravo cannot tell if a post went out");
    expect(m.body).toContain('(to Fake Poster)');
    expect(m.body).not.toContain("@");
    expect(m.body).not.toMatch(/checking/i);
    expect(m.body).toContain("LinkedIn never gave a clear answer, and it may or may not be live.");
    expect(m.body).toContain("Spectravo cannot look up your LinkedIn posts, so please open LinkedIn, go to your profile and look at Posts.");
    expect(m.body).toContain("Spectravo will not send it again by itself.");
    expect(m.body).toContain("Do not post it again until you have looked.");
    expect(m.body).not.toContain("Check your profile");
    expect(m.body).toContain("Details: http://localhost:3000/posts/abc");
    expect(m.link).toBe("http://localhost:3000/posts/abc");
    expect(m.urgent).toBe(true);
  });
  it("a profile link, if one were ever given, is never invented for it: the link stays Spectravo's page", () => {
    expect(buildAlertMessage(li({ profileUrl: "https://example.test/should-not-be-used" })).link).toBe("http://localhost:3000/posts/abc");
  });
  it("without humanOnly (Bluesky, and every caller before this change) the alert is the old one, word for word", () => {
    const m = buildAlertMessage(ctx({ kind: "unknown_stuck", externalUrl: null }));
    expect(m.title).toBe("Please check Bluesky: Spectravo cannot tell if a post went out");
    expect(m.body).toBe(
      [
        '"Day 7 of building Spectravo: the scheduler survived me kill -9ing it." (to @daksh.bsky.social)',
        "Bluesky never gave a clear answer and Spectravo has been checking for over an hour. It may or may not be live. Do not post it again until you have looked.",
        "Check your profile: https://bsky.app/profile/daksh.bsky.social",
        "Details: http://localhost:3000/posts/abc",
      ].join("\n"),
    );
    expect(m.link).toBe("https://bsky.app/profile/daksh.bsky.social");
  });
});
