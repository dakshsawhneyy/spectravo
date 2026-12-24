// S-210: the alert words and the status words moved into pure files (alert-message.ts, status-words.ts) so the website can build with only its own
// npm install. This test proves the move changed NOT ONE character of what a person reads.
//
//   * src/lib/split-frozen/ holds the text of main 761168e (alerts.ts words + status.ts), byte for byte (checked against git below when git has it).
//   * every alert kind x platform x state is run through the frozen text and the split, and every Shown state likewise; the results must be deep-equal.
//   * the website's stand-ins (a table for isHumanOnly, token shapes for scrub) are compared with the real ones for every platform id.
//
// When the split is merged and reviewed: delete src/lib/split-frozen/ and this file's grids (the ordinary word tests stay).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it } from "vitest";
import { ALERT_KINDS } from "@/db/schema";
import * as alertsApp from "@/lib/alerts";
import * as alertMessage from "@/lib/alert-message";
import * as statusApp from "@/lib/status";
import * as statusWords from "@/lib/status-words";
import { scrubShapes } from "@/lib/scrub-shapes";
import { isHumanOnly } from "@/lib/human-only";
import { PLATFORMS_WITH_AUTOMATIC_LOOKUP, isHumanOnlyByTable } from "@/lib/human-only-table";
import { ABSENT_BY_USER_CODE } from "@/lib/absent-by-user";
import { platformName } from "@/lib/platform-name";
import { PLATFORM_IDS } from "@/platforms/rules";
import { buildAlertMessage as frozenBuild, excerpt as frozenExcerpt, type AlertContext as FrozenContext } from "./split-frozen/alert-words.frozen";
import { describeVariant as frozenDescribe, describeWhen as frozenWhen, type VariantView } from "./split-frozen/status.frozen";

const FROZEN_COMMIT = "761168e";
const MARKER = "// ---- FROZEN TEXT STARTS ----\n";

const NOW = new Date("2026-12-04T15:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
const MIN = 60_000;

// Strings shaped like a login token are joined at run time: the repo's secret scan flags them in a file.
const JWT_SHAPE = ["eyJ", "hbGciOiJIUzI1", ".", "eyJzdWIiOiIxMjM0", ".", "c2lnbmF0dXJl"].join("");
const BEARER_SHAPE = ["Bear", "er ", "abcdefgh", "12345678", "xyz"].join("");
const HOOK_SHAPE = ["https://discord", ".com/api/webhooks/", "123456/", "abcdefXYZ"].join("");

const PLATFORMS: (string | undefined)[] = [undefined, ...PLATFORM_IDS, "mastodon"];

describe("S-210 the frozen copy is main's text", () => {
  it("the frozen alert words are exactly the words of alerts.ts on main (when git has that commit)", () => {
    const frozen = readFileSync(new URL("./split-frozen/alert-words.frozen.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    const text = frozen.slice(frozen.indexOf(MARKER) + MARKER.length);
    expect(text.length).toBeGreaterThan(5000);
    const main = tryGit(["show", `${FROZEN_COMMIT}:src/lib/alerts.ts`]);
    if (main === null) return; // an archive copy without history: the Skeptic's `git show` does this check by hand
    expect(main.replace(/\r\n/g, "\n").includes(text)).toBe(true);
  });
  it("the frozen status.ts is main's status.ts (when git has that commit)", () => {
    const frozen = readFileSync(new URL("./split-frozen/status.frozen.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    expect(frozen.length).toBeGreaterThan(10_000);
    const main = tryGit(["show", `${FROZEN_COMMIT}:src/lib/status.ts`]);
    if (main === null) return;
    expect(main.replace(/\r\n/g, "\n")).toBe(frozen);
  });
});

function tryGit(args: string[]): string | null {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], cwd: new URL("../..", import.meta.url) });
  } catch {
    return null;
  }
}

describe("S-210 the split keeps every existing import working", () => {
  it("alerts.ts re-exports the very same functions", () => {
    expect(alertsApp.buildAlertMessage).toBe(alertMessage.buildAlertMessage);
    expect(alertsApp.excerpt).toBe(alertMessage.excerpt);
  });
  it("status.ts re-exports describeWhen, and describeVariant exists", () => {
    expect(statusApp.describeWhen).toBe(statusWords.describeWhen);
    expect(typeof statusApp.describeVariant).toBe("function");
    expect(typeof statusWords.describeVariantPure).toBe("function");
  });
  it("the alert kinds of the pure file are the database's (7)", () => {
    expect([...ALERT_KINDS].sort()).toEqual(["check_needed", "connection_expired", "connection_expiring", "failed", "live", "missed", "unknown_stuck"]);
  });
  it("the absent-by-user code in the words is the real one", () => {
    expect(statusWords.ABSENT_BY_USER_CODE_WORDS).toBe(ABSENT_BY_USER_CODE);
  });
});

describe("S-210 alert words: split === main, every kind x platform x state", () => {
  it("excerpt", () => {
    const texts = ["", "short", "  many   spaces\n\nand\tlines  ", "x".repeat(100), "x".repeat(101), "é".repeat(150), "a b ".repeat(80)];
    for (const t of texts) for (const max of [undefined, 1, 5, 100, 500]) expect(alertMessage.excerpt(t, max)).toBe(frozenExcerpt(t, max));
  });

  it("buildAlertMessage over the whole grid", () => {
    const schedules: { scheduledAt: Date | null; timeZone: string | null }[] = [
      { scheduledAt: null, timeZone: null },
      { scheduledAt: new Date("2026-12-04T16:30:00Z"), timeZone: "Asia/Kolkata" },
      { scheduledAt: new Date("2026-07-01T09:05:00Z"), timeZone: null },
    ];
    const triple = [undefined, false, true] as const;
    const pausedCounts = [undefined, 0, 1, 2] as const;
    const expires = [undefined, new Date("2027-02-20T10:00:00Z")] as const;
    const urls = [
      { externalUrl: null, profileUrl: null },
      { externalUrl: "https://bsky.app/profile/x/post/3k", profileUrl: "https://bsky.app/profile/x" },
    ];
    const mixes = [
      { errorMessage: null, attemptsMade: 1, postBody: "short post" },
      { errorMessage: "Bluesky said no.", attemptsMade: 3, postBody: `  a long\n\n post ${"word ".repeat(40)}` },
      { errorMessage: "Bluesky said no.", attemptsMade: 1, postBody: "é".repeat(120) },
      { errorMessage: null, attemptsMade: 2, postBody: "" },
    ];
    let cases = 0;
    const different: unknown[] = [];
    for (const kind of ALERT_KINDS)
      for (const platform of ["bluesky", "x", "linkedin", "threads", "mastodon"])
        for (const humanOnly of triple)
          for (const lookedNotSeen of triple)
            for (const loginEnded of triple)
              for (const loginActive of triple)
                for (const pausedCount of pausedCounts)
                  for (const hardExpiresAt of expires)
                    for (const sch of schedules)
                      for (const u of urls)
                        for (const m of mixes) {
                          const ctx: FrozenContext = {
                            kind,
                            platformName: platformName(platform),
                            accountLabel: humanOnly ? "Daksh Sawhney" : "daksh.bsky.social",
                            ...sch,
                            ...u,
                            ...m,
                            statusUrl: "http://127.0.0.1:3000/posts/abc",
                            graceMinutes: 15,
                            humanOnly,
                            lookedNotSeen,
                            loginEnded,
                            loginActive,
                            pausedCount,
                            hardExpiresAt,
                          };
                          cases++;
                          const a = frozenBuild(ctx);
                          const b = alertMessage.buildAlertMessage(ctx);
                          if (!isDeepStrictEqual(a, b) && different.length < 3) different.push({ ctx, a, b });
                        }
    // 7 kinds x 5 platforms x 3^4 flags x 4 paused x 2 expiry x 3 schedules x 2 urls x 4 mixes
    expect(cases).toBe(7 * 5 * 81 * 4 * 2 * 3 * 2 * 4);
    expect(different).toEqual([]);
    console.info(`S-210 alert grid: ${cases} contexts compared, 0 different`);
  }, 600_000);

  it("the grid really reaches every sentence (a guard against a grid that misses a branch)", () => {
    const seen = new Set<string>();
    for (const kind of ALERT_KINDS)
      for (const humanOnly of [false, true])
        for (const lookedNotSeen of [false, true])
          for (const loginEnded of [false, true])
            for (const pausedCount of [undefined, 0, 1, 2]) {
              const m = alertMessage.buildAlertMessage({
                kind, platformName: "LinkedIn", accountLabel: "A", postBody: "p", scheduledAt: null, timeZone: null, externalUrl: null, errorMessage: null,
                attemptsMade: 2, profileUrl: null, statusUrl: "http://x/p", graceMinutes: 15, humanOnly, lookedNotSeen, loginEnded, loginActive: true, pausedCount,
              });
              seen.add(`${m.title}\n${m.body}`);
            }
    // looked-not-seen, login-ended, human-only and paused counts each add sentences: far more than one sentence per kind
    const all = [...seen].join(" | ");
    expect(all).toMatch(/was not sent \(missed\)/);
    expect(all).toMatch(/login had ended and was not reconnected/);
    expect(all).toMatch(/did not confirm this post/);
    expect(all).toMatch(/paused, not lost/);
    expect(all).toMatch(/No posts were waiting/);
    expect(all).toMatch(/Spectravo has been checking|never gave a clear answer, and it may or may not be live/);
    expect(seen.size).toBeGreaterThan(20);
  });
});

describe("S-210 status words: split === main, every state", () => {
  const statuses = ["scheduled", "publishing", "published", "failed", "cancelled", "missed", "paused", "queued", "draft"];
  const attempts: VariantView["attempt"][] = [
    null,
    { status: "succeeded", errorMessage: null },
    { status: "failed", errorMessage: "Bluesky refused the saved login." },
    { status: "failed", errorMessage: null },
    { status: "failed", errorMessage: "Nope.", errorCode: ABSENT_BY_USER_CODE },
    { status: "failed", errorMessage: null, errorCode: ABSENT_BY_USER_CODE },
    { status: "failed", errorMessage: `It said ${JWT_SHAPE} and ${BEARER_SHAPE} and ${HOOK_SHAPE} today.` },
    { status: "unknown", errorMessage: null },
    { status: "unknown", errorMessage: "  Please open LinkedIn and look at your Posts.  " },
    { status: "unknown", errorMessage: `Look. ${JWT_SHAPE}` },
    { status: "started", errorMessage: null },
  ];
  const times = [
    { scheduledAt: undefined, scheduledTimezone: undefined },
    { scheduledAt: null, scheduledTimezone: null },
    { scheduledAt: at(60 * MIN), scheduledTimezone: "Asia/Kolkata" },
    { scheduledAt: at(MIN), scheduledTimezone: undefined },
    { scheduledAt: at(-MIN), scheduledTimezone: "UTC" },
    { scheduledAt: at(-5 * MIN), scheduledTimezone: "Asia/Kolkata" },
    { scheduledAt: at(-20 * MIN), scheduledTimezone: null },
    { scheduledAt: at(-180 * MIN), scheduledTimezone: "America/New_York" },
  ];
  const triple = [undefined, false, true] as const;

  function compare(views: Iterable<VariantView>): { cases: number; different: unknown[]; pureDifferent: unknown[] } {
    let cases = 0;
    const different: unknown[] = [];
    const pureDifferent: unknown[] = [];
    for (const v of views) {
      cases++;
      const a = frozenDescribe(v);
      const b = statusApp.describeVariant(v);
      const c = statusWords.describeVariantPure(v);
      if (!isDeepStrictEqual(a, b) && different.length < 3) different.push({ v, a, b });
      if (!isDeepStrictEqual(a, c) && pureDifferent.length < 3) pureDifferent.push({ v, a, c });
    }
    return { cases, different, pureDifferent };
  }

  // Grid 1: every status x every attempt x every platform id (and one nobody knows) x the times x the flags. The platform's link only matters for a
  // published post, so it is varied only there (the other statuses get null): fewer runs, the same reach.
  function* gridOne(): Generator<VariantView> {
    for (const status of statuses)
      for (const attempt of attempts)
        for (const platform of PLATFORMS)
          for (const externalUrl of status === "published" ? [null, "https://bsky.app/profile/x/post/3k"] : [null])
            for (const t of times)
              for (const missedLoginEnded of [false, true])
                for (const loginActive of triple)
                  for (const confirmedByUser of [false, true])
                    for (const anyLookNotSeen of [false, true])
                      yield { status, attempt, platform, externalUrl, ...t, graceMinutes: 15, maxAttempts: 4, now: NOW, missedLoginEnded, loginActive, confirmedByUser, anyLookNotSeen };
  }

  // Grid 2: the retry, attempt-count and grace fields, on the statuses that read them.
  const gridTwoStatuses = ["scheduled", "failed", "paused", "missed", "publishing"];
  const gridTwoAttempts = [attempts[0], attempts[1], attempts[2], attempts[5], attempts[6], attempts[7], attempts[10]];
  const gridTwoTimes = [times[1], times[2], times[4], times[5], times[6], times[7]];
  function* gridTwo(): Generator<VariantView> {
    for (const status of gridTwoStatuses)
      for (const attempt of gridTwoAttempts)
        for (const platform of ["bluesky", "linkedin"])
          for (const retryAt of [undefined, at(10 * MIN), at(MIN), at(-MIN)])
            for (const attemptCount of [undefined, 1, 3])
              for (const attemptsAtSchedule of [undefined, 0, 2])
                for (const maxAttempts of [undefined, 4])
                  for (const graceMinutes of [undefined, 5])
                    for (const t of gridTwoTimes)
                      for (const anyLookNotSeen of [false, true])
                        yield { status, attempt, platform, externalUrl: null, ...t, retryAt, attemptCount, attemptsAtSchedule, maxAttempts, graceMinutes, now: NOW, anyLookNotSeen };
  }

  it("describeVariant (app) and describeVariantPure (website) === main's describeVariant: grid 1 (states x flags)", () => {
    const r = compare(gridOne());
    expect(r.cases).toBe(10 * 11 * 6 * 8 * 2 * 3 * 2 * 2);
    expect(r.different).toEqual([]);
    expect(r.pureDifferent).toEqual([]);
    console.info(`S-210 status grid 1: ${r.cases} views compared x 2 (app door, pure), 0 different`);
  }, 600_000);

  it("describeVariant (app) and describeVariantPure (website) === main's: grid 2 (retries, counts, grace)", () => {
    const r = compare(gridTwo());
    expect(r.cases).toBe(5 * 7 * 2 * 4 * 3 * 3 * 2 * 2 * 6 * 2);
    expect(r.different).toEqual([]);
    expect(r.pureDifferent).toEqual([]);
    console.info(`S-210 status grid 2: ${r.cases} views compared x 2 (app door, pure), 0 different`);
  }, 600_000);

  it("describeWhen", () => {
    for (const z of [null, "UTC", "Asia/Kolkata", "America/New_York"]) for (const d of [at(0), at(-500 * MIN), new Date("2026-07-01T00:00:00Z")]) expect(statusWords.describeWhen(d, z)).toBe(frozenWhen(d, z));
  });

  it("the grid reaches the human-only, looked-not-seen, login-ended and paused sentences", () => {
    const details = new Set<string>();
    for (const v of gridOne()) {
      if (v.platform !== "linkedin" && v.platform !== "bluesky") continue;
      const s = statusWords.describeVariantPure(v);
      details.add(s.detail);
    }
    const all = [...details].join("\n");
    expect(all).toMatch(/Please open LinkedIn/);
    expect(all).toMatch(/login had ended/);
    expect(all).toMatch(/Paused: your/);
    expect(all).toMatch(/Nothing was posted\./);
    expect(details.size).toBeGreaterThan(60);
  }, 120_000);
});

describe("S-210 the website's stand-ins are the app's real answers", () => {
  it("isHumanOnlyByTable === isHumanOnly for every platform id and for ids nobody knows", () => {
    const ids = [...PLATFORM_IDS, "mastodon", "", "Bluesky", "BLUESKY", "__proto__", "constructor", "linkedin "];
    for (const id of ids) expect({ id, table: isHumanOnlyByTable(id) }).toEqual({ id, table: isHumanOnly(id) });
    // every platform of the rules has been looked at, and the table's own list is only platforms that exist
    expect(PLATFORM_IDS.length).toBeGreaterThanOrEqual(4);
    for (const p of PLATFORMS_WITH_AUTOMATIC_LOOKUP) expect(PLATFORM_IDS).toContain(p);
    expect(isHumanOnly("bluesky")).toBe(false);
    expect(isHumanOnly("linkedin")).toBe(true);
  });

  it("scrubShapes: the part of scrub() that needs no config, same as main's three replaces", () => {
    const oldScrub = (text: string) =>
      text
        .replace(/eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, "[hidden]")
        .replace(/https?:\/\/(?:[a-z0-9-]+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\S+/gi, "[hidden]")
        .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "[hidden]");
    const texts = [
      "",
      "plain words",
      JWT_SHAPE,
      `a ${JWT_SHAPE} b ${JWT_SHAPE}`,
      BEARER_SHAPE,
      `x ${BEARER_SHAPE.toLowerCase()} y`,
      `see ${HOOK_SHAPE} now`,
      HOOK_SHAPE.replace("https", "http").toUpperCase(),
      "Bearer short",
      "eyJ.abc.def",
      `${JWT_SHAPE}\n${BEARER_SHAPE}\n${HOOK_SHAPE}`,
    ];
    for (const t of texts) {
      expect(scrubShapes(t)).toBe(oldScrub(t));
      // with no secret configured, the app's scrub() is exactly the shapes
      expect(alertsApp.scrub(t, { discordUrl: null, ntfy: null, appBaseUrl: "http://localhost:3000" })).toBe(oldScrub(t));
    }
    // and with a configured secret it still blanks it (the part that stays in alerts.ts)
    expect(alertsApp.scrub("topic my-topic-1234 here", { discordUrl: null, ntfy: { baseUrl: "https://ntfy.sh", topic: "my-topic-1234", token: null }, appBaseUrl: "http://localhost:3000" })).toBe("topic [hidden] here");
  });
});
