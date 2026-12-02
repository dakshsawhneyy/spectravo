import { describe, expect, it } from "vitest";
import { describeVariant } from "./status";

describe("status wording", () => {
  it("queued -> publishing -> live (with link)", () => {
    expect(describeVariant({ status: "scheduled", externalUrl: null, attempt: null })).toMatchObject({ state: "queued", inFlight: true });
    expect(describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "started", errorMessage: null } })).toMatchObject({
      state: "publishing",
      inFlight: true,
    });
    const live = describeVariant({ status: "published", externalUrl: "https://bsky.app/profile/a/post/b", attempt: { status: "succeeded", errorMessage: null } });
    expect(live).toMatchObject({ state: "live", link: "https://bsky.app/profile/a/post/b", inFlight: false });
  });

  it("unknown says 'not sure yet' in plain words and keeps checking", () => {
    const s = describeVariant({ status: "publishing", externalUrl: null, attempt: { status: "unknown", errorMessage: "timeout" } });
    expect(s.state).toBe("unknown");
    expect(s.detail).toMatch(/not sure yet/i);
    expect(s.detail).toMatch(/checking/i);
    expect(s.inFlight).toBe(true);
    expect(s.link).toBeNull();
  });

  it("failed shows the plain reason and stops refreshing", () => {
    const s = describeVariant({ status: "failed", externalUrl: null, attempt: { status: "failed", errorMessage: "Bluesky refused this post. Nothing was posted." } });
    expect(s).toMatchObject({ state: "failed", inFlight: false });
    expect(s.detail).toBe("Bluesky refused this post. Nothing was posted.");
  });
});
