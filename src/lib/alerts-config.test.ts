import { afterEach, describe, expect, it, vi } from "vitest";

// warnOnce keeps its memory at module level, so every test loads a fresh copy of the module.
async function freshAlerts() {
  vi.resetModules();
  return await import("@/lib/alerts");
}

describe("APP_BASE_URL that cannot be used (F11): warn once, fall back to localhost", () => {
  afterEach(() => vi.restoreAllMocks());

  it("plain http on a non-loopback host (a VPS over http) falls back AND warns exactly once, without echoing the value", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { readAlertConfig } = await freshAlerts();
    for (let i = 0; i < 3; i++) {
      expect(readAlertConfig({ APP_BASE_URL: "http://203.0.113.7:3000/secret-path" }).appBaseUrl).toBe("http://localhost:3000");
    }
    expect(warn).toHaveBeenCalledTimes(1);
    const msg = String(warn.mock.calls[0][0]);
    expect(msg).toContain("APP_BASE_URL");
    expect(msg).toContain("localhost");
    expect(msg).not.toContain("203.0.113.7");
    expect(msg).not.toContain("secret-path");
  });

  it("no warning when it is unset, https, or http on loopback", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { readAlertConfig } = await freshAlerts();
    expect(readAlertConfig({}).appBaseUrl).toBe("http://localhost:3000");
    expect(readAlertConfig({ APP_BASE_URL: "" }).appBaseUrl).toBe("http://localhost:3000");
    expect(readAlertConfig({ APP_BASE_URL: "https://spectravo.example.com/" }).appBaseUrl).toBe("https://spectravo.example.com");
    expect(readAlertConfig({ APP_BASE_URL: "http://localhost:3400" }).appBaseUrl).toBe("http://localhost:3400");
    expect(warn).not.toHaveBeenCalled();
  });
});
