import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { buildAlertMessage, type AlertContext } from "@/lib/alerts";
import {
  alreadySendingMessage,
  cannotDecryptMessage,
  connectFirstMessage,
  interruptedMessage,
  liveDetail,
  noProviderMessage,
  noRecordMessage,
  notSureDetail,
  notSureHumanDetail,
  platformName,
  sendingDetail,
  unexpectedErrorMessage,
} from "@/lib/platform-name";
import { explainRefusal } from "@/lib/schedule";
import { SCHEDULE_MESSAGES, messageFor } from "@/lib/schedule-messages";
import { describeVariant } from "@/lib/status";

// Test 47 (design 1d): every sentence that used to say "Bluesky" no matter what takes its platform's name from ONE helper.
// With "bluesky" the text is byte for byte the old text; with "x" and "linkedin" the word "Bluesky" never appears.

const OLD = {
  live: "Your post is live on Bluesky.",
  notSure:
    "We're not sure yet whether this went out. Bluesky didn't give us a clear answer, so we're checking. " +
    "This page updates by itself. Please don't post it again until it says Live or Failed.",
  sending: "Sending it to Bluesky now.",
  alreadySending: "It is being sent to Bluesky right now, so it can no longer be changed. This page will show whether it went out.",
  connectFirst: "Connect Bluesky first.",
  cannotDecrypt:
    "Spectravo could not unlock the saved Bluesky login (is ENCRYPTION_KEY the one used when you connected?). Reconnect Bluesky. Nothing was posted.",
  noRecord: "Bluesky has no record of this post. Nothing was posted.",
};

const sentences = (platform: string) => ({
  live: describeVariant({ status: "published", externalUrl: "https://example.test/p", attempt: null, platform }).detail,
  notSure: describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "unknown", errorMessage: null }, platform }).detail,
  sending: describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "started", errorMessage: null }, platform }).detail,
  alreadySending: (explainRefusal("publishing", "cancel", platform) as { message: string }).message,
  connectFirst: connectFirstMessage(platform),
  cannotDecrypt: cannotDecryptMessage(platform),
  noRecord: noRecordMessage(platform),
});

describe("test 47: the sentences that named Bluesky", () => {
  it("with bluesky each one equals the old string, byte for byte", () => {
    expect(sentences("bluesky")).toEqual(OLD);
  });

  it("with no platform given (the callers that existed before M5) they are the Bluesky text", () => {
    expect(describeVariant({ status: "published", externalUrl: null, attempt: null }).detail).toBe(OLD.live);
    expect((explainRefusal("publishing", "cancel") as { message: string }).message).toBe(OLD.alreadySending);
    expect(SCHEDULE_MESSAGES.already_sending).toBe(OLD.alreadySending);
    expect(messageFor(SCHEDULE_MESSAGES, "already_sending")).toBe(OLD.alreadySending);
  });

  it.each(["x", "linkedin", "threads"])("with %s the word Bluesky never appears, and the platform's own name does", (platform) => {
    const name = platformName(platform);
    for (const [key, text] of Object.entries(sentences(platform))) {
      expect(text, key).not.toMatch(/bluesky/i);
      expect(text, key).toContain(name);
    }
    expect(messageFor(SCHEDULE_MESSAGES, "already_sending", platform)).toBe(alreadySendingMessage(platform));
    expect(messageFor(SCHEDULE_MESSAGES, "already_sending", platform)).not.toMatch(/bluesky/i);
  });

  it("the alert titles take the same name (alerts.test.ts keeps pinning the Bluesky ones unedited)", () => {
    const ctx = (platform: string): AlertContext => ({
      kind: "live",
      platformName: platformName(platform),
      accountLabel: "me",
      postBody: "hello",
      scheduledAt: null,
      timeZone: null,
      externalUrl: "https://example.test/p",
      errorMessage: null,
      attemptsMade: 1,
      profileUrl: null,
      statusUrl: "http://127.0.0.1:3000/posts/1",
      graceMinutes: 15,
    });
    expect(buildAlertMessage(ctx("bluesky")).title).toBe("Your post is live on Bluesky");
    expect(buildAlertMessage(ctx("x")).title).toBe("Your post is live on X");
    expect(buildAlertMessage(ctx("linkedin")).title).toBe("Your post is live on LinkedIn");
  });

  it("S-135 F7: the 'no provider' sentence names the platform and never shows the raw id or quotes", () => {
    expect(noProviderMessage("x")).toBe("Spectravo cannot post to X yet. Nothing was posted.");
    expect(noProviderMessage("linkedin")).toBe("Spectravo cannot post to LinkedIn yet. Nothing was posted.");
    expect(noProviderMessage("bluesky")).toBe("Spectravo cannot post to Bluesky yet. Nothing was posted.");
    for (const p of ["x", "linkedin", "threads"]) expect(noProviderMessage(p)).not.toContain('"');
    expect(noProviderMessage("linkedin")).not.toContain("linkedin"); // the raw lower-case id is not in it, only the label
  });

  it("an unknown platform id is shown as it is, never as an empty word", () => {
    expect(platformName("mastodon")).toBe("mastodon");
    expect(liveDetail("mastodon")).toBe("Your post is live on mastodon.");
    expect(notSureDetail("x")).toContain("X didn't give us a clear answer");
    expect(sendingDetail("linkedin")).toBe("Sending it to LinkedIn now.");
  });
});

// Guard against the sentences being typed in again somewhere: the old text, with the word Bluesky in it, may only live in this
// file's OLD table. Anything else would mean a site that cannot name another platform.
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

describe("test 47: nobody types the Bluesky sentences again", () => {
  const ROOT = path.resolve(__dirname, "..");
  const files = walk(ROOT).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f));
  const fragments = [
    "Your post is live on Bluesky",
    "Bluesky didn't give us a clear answer",
    "Sending it to Bluesky now",
    "being sent to Bluesky right now",
    "Connect Bluesky first",
    "could not unlock the saved Bluesky",
    "Bluesky has no record of this post",
  ];
  it.each(fragments)("no source file spells %j", (fragment) => {
    const hits = files.filter((f) => readFileSync(f, "utf8").includes(fragment)).map((f) => path.relative(ROOT, f));
    expect(hits).toEqual([]);
  });
  it("the page, status and worker sites really use the helper (the guard above is not vacuous)", () => {
    const uses: Array<[string, string]> = [
      // S-210: the status sentences moved from lib/status.ts into lib/status-words.ts (status.ts re-exports them); the guard follows the words.
      ["lib/status-words.ts", "liveDetail("],
      ["lib/schedule.ts", "alreadySendingMessage("],
      ["worker/jobs/publish.ts", "cannotDecryptMessage("],
      ["worker/jobs/resolve-unknown.ts", "noRecordMessage("],
      ["worker/jobs/send-alerts.ts", "platformName("],
      ["app/page.tsx", "connectFirstMessage("],
    ];
    for (const [file, call] of uses) expect(readFileSync(path.join(ROOT, file), "utf8"), file).toContain(call);
  });
});

// S-159 F1: the two worker sentences that said "We are checking." keep the old text for every platform that IS looked up, and say the true thing for one that is not.
describe("S-159 F1: interrupted / unexpected-error sentences", () => {
  const OLD_INTERRUPTED = "Spectravo stopped before it heard back from the platform. The post may or may not have gone out. We are checking.";
  const OLD_UNEXPECTED = "Spectravo hit an unexpected error while posting. The post may or may not have gone out. We are checking.";
  it("not human-only (Bluesky): byte for byte the old sentences, whatever the platform", () => {
    for (const p of ["bluesky", null, "x"]) {
      expect(interruptedMessage(p, false)).toBe(OLD_INTERRUPTED);
      expect(unexpectedErrorMessage(p, false)).toBe(OLD_UNEXPECTED);
    }
  });
  it("human-only: names the platform, says Spectravo cannot look, where to look, and that it will not send again; never 'checking'", () => {
    expect(interruptedMessage("linkedin", true)).toBe(
      "Spectravo stopped before it heard back from LinkedIn. The post may or may not have gone out. " +
        "Spectravo cannot look up your LinkedIn posts, so please open LinkedIn, go to your profile and look at Posts. Spectravo will not send it again by itself.",
    );
    expect(unexpectedErrorMessage("linkedin", true)).toBe(
      "Spectravo hit an unexpected error while posting. The post may or may not have gone out. " +
        "Spectravo cannot look up your LinkedIn posts, so please open LinkedIn, go to your profile and look at Posts. Spectravo will not send it again by itself.",
    );
    for (const m of [interruptedMessage("linkedin", true), unexpectedErrorMessage("linkedin", true), notSureHumanDetail("linkedin")]) {
      expect(m).not.toMatch(/checking|updates by itself|bluesky/i);
    }
  });
  it("with no platform to name it falls back to the old sentence rather than print 'null'", () => {
    expect(interruptedMessage(null, true)).toBe(OLD_INTERRUPTED);
  });
});

// S-161 F1: "already_sending" for a stuck (unknown) tab of a platform nobody can look up. Bluesky's sentence is the old one, byte for byte.
describe("S-161 F1: already_sending sentences for a stuck human-only tab", () => {
  const OLD_BLUESKY = "It is being sent to Bluesky right now, so it can no longer be changed. This page will show whether it went out.";
  const TRUE_LINKEDIN = "Spectravo is not sure whether this went out, so it cannot be changed. Open LinkedIn, go to your profile and look at Posts.";
  it("without the flag (every existing caller) the sentence is the old one, for every platform", () => {
    expect(alreadySendingMessage("bluesky")).toBe(OLD_BLUESKY);
    expect(alreadySendingMessage("bluesky", false)).toBe(OLD_BLUESKY);
    expect(alreadySendingMessage("linkedin", false)).toBe("It is being sent to LinkedIn right now, so it can no longer be changed. This page will show whether it went out.");
    expect((explainRefusal("publishing", "cancel", "bluesky", false) as { message: string }).message).toBe(OLD_BLUESKY);
    expect(messageFor(SCHEDULE_MESSAGES, "already_sending", "bluesky", false)).toBe(OLD_BLUESKY);
  });
  it("with the flag it says Spectravo is not sure and where to look, and never 'being sent', 'will show whether' or 'Reload'", () => {
    expect(alreadySendingMessage("linkedin", true)).toBe(TRUE_LINKEDIN);
    expect((explainRefusal("publishing", "cancel", "linkedin", true) as { message: string }).message).toBe(TRUE_LINKEDIN);
    expect((explainRefusal("publishing", "reschedule", "linkedin", true) as { message: string }).message).toBe(TRUE_LINKEDIN);
    expect(messageFor(SCHEDULE_MESSAGES, "already_sending", "linkedin", true)).toBe(TRUE_LINKEDIN);
    expect(TRUE_LINKEDIN).not.toMatch(/being sent|will show whether|reload|checking|bluesky/i);
  });
  it("the flag only matters for a status of publishing and for the already_sending code", () => {
    expect((explainRefusal("published", "cancel", "linkedin", true) as { code: string }).code).toBe("already_live");
    expect(messageFor(SCHEDULE_MESSAGES, "already_live", "linkedin", true)).toBe(SCHEDULE_MESSAGES.already_live);
  });
});
