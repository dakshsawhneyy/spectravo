import { describe, expect, it } from "vitest";

describe("the Spectravo line", () => {
  it("is the agreed sentence, and the status under it says only what the front page's own list says", async () => {
    const { SPECTRAVO_LINE, spectravoStatus } = await import("./spectravo");
    const { PLATFORMS } = await import("~/lib/site");
    expect(SPECTRAVO_LINE).toBe("Spectravo does this for you, from one calendar.");
    const s = spectravoStatus();
    expect(s).toMatch(/^Not released yet\./);
    for (const p of PLATFORMS.filter((x) => x.state === "live")) expect(s).toContain(`${p.name} works today`);
    for (const p of PLATFORMS.filter((x) => x.state === "wip")) expect(s).toContain(p.name);
    for (const p of PLATFORMS.filter((x) => x.state !== "live" && x.state !== "wip")) expect(s).not.toContain(p.name);
  });
});
