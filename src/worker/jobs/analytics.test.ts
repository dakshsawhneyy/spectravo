import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { READ_PLATFORMS } from "@/lib/analytics/config";
import { READERS, analyticsStopRequested, blueskyReader, resetAnalyticsStop, stopAnalytics } from "./analytics";

// S-299: the worker job. The page says which networks are READ from READ_PLATFORMS; the worker reads the networks in READERS. They must be the same list, or the
// page would show numbers for a network nobody reads (or hide numbers of one that is read).
describe("the analytics job", () => {
  it("the networks the worker reads are exactly the networks the page says are read", () => {
    expect(Object.keys(READERS).sort()).toEqual([...READ_PLATFORMS].sort());
    expect(READERS.bluesky).toBe(blueskyReader);
    expect(blueskyReader).toMatchObject({ mode: "bluesky", source: "bluesky_getposts" });
  });

  it("the Bluesky reader's address rule is the strict one: only the connection's own post addresses", () => {
    const did = "did:plc:" + "a".repeat(24);
    expect(blueskyReader.isReadable(`at://${did}/app.bsky.feed.post/3kabc`, did)).toBe(true);
    expect(blueskyReader.isReadable(`at://did:plc:${"b".repeat(24)}/app.bsky.feed.post/3kabc`, did)).toBe(false);
    expect(blueskyReader.isReadable(`at://${did}/app.bsky.feed.like/3kabc`, did)).toBe(false);
    expect(blueskyReader.isReadable("https://bsky.app/profile/x/post/3kabc", did)).toBe(false);
  });

  it("the stop flag goes up once and the tick's `shouldStop` sees it", () => {
    resetAnalyticsStop();
    expect(analyticsStopRequested()).toBe(false);
    stopAnalytics();
    expect(analyticsStopRequested()).toBe(true);
    resetAnalyticsStop();
  });

  it("the worker starts the loop, raises the stop flag BEFORE it waits for the loop to finish, and waits for it (drain)", () => {
    const src = readFileSync(new URL("../index.ts", import.meta.url), "utf8");
    expect(src).toContain('every("reading analytics", ANALYTICS_EVERY_MS');
    expect(src).toContain("analytics.start()");
    const stop = src.indexOf("stopAnalytics();");
    const drain = src.indexOf("analytics.idle()");
    expect(stop).toBeGreaterThan(0);
    expect(drain).toBeGreaterThan(stop); // flag first, then the wait
    expect(src.indexOf("analytics.stop();")).toBeGreaterThan(stop);
  });
});
