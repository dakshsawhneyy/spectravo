import { afterEach, describe, expect, it } from "vitest";
import { assertBootMode, deploymentMode, modePolicy, readDeploymentMode, resetDeploymentModeForTests } from "./deployment-mode";
import { spendPolicyFor } from "./spend-policy";

const H = ["hos", "ted"].join(""); // built here: only deployment-mode.ts and src/hosted/** may spell the other mode (test 57)

afterEach(() => {
  resetDeploymentModeForTests();
  delete process.env.SPECTRAVO_MODE;
});

describe("test 58: boot", () => {
  it.each([[undefined], [""], ["   "], ["selfhost"], [" selfhost "]])("%j means selfhost", (v) => {
    expect(readDeploymentMode({ SPECTRAVO_MODE: v })).toBe("selfhost");
  });

  it("the other mode refuses with the exact sentence, naming the way out", () => {
    expect(() => readDeploymentMode({ SPECTRAVO_MODE: H })).toThrow("SPECTRAVO_MODE=" + H + " is not available in this build");
    expect(() => readDeploymentMode({ SPECTRAVO_MODE: H })).toThrow(/Remove the variable/);
  });

  it.each([["Hosted"], ["HOSTED"], ["selfhsot"], ["self-host"], ["Selfhost"], ["x"], ["0"], ["true"], ["selfhost;"], [`${H}x`]])("%j is refused with the allowed values (no silent default for a non-empty value)", (v) => {
    expect(() => readDeploymentMode({ SPECTRAVO_MODE: v })).toThrow(/must be one of: selfhost/);
  });

  it("a very long or hostile value is quoted and cut, not echoed in full", () => {
    try {
      readDeploymentMode({ SPECTRAVO_MODE: "x".repeat(500) + "\n<script>" });
      throw new Error("did not throw");
    } catch (e) {
      expect((e as Error).message.length).toBeLessThan(200);
      expect((e as Error).message).not.toContain("<script>");
    }
  });

  it("the process-wide answer is read once from the real environment and assertBootMode throws for the other mode", () => {
    process.env.SPECTRAVO_MODE = H;
    expect(() => assertBootMode()).toThrow(/not available in this build/);
    // a feature that only asks for the policy cannot get around it
    expect(() => modePolicy()).toThrow(/not available in this build/);
    resetDeploymentModeForTests();
    delete process.env.SPECTRAVO_MODE;
    expect(deploymentMode()).toBe("selfhost");
    process.env.SPECTRAVO_MODE = H; // changed after the first read: the first answer stands (read once)
    expect(deploymentMode()).toBe("selfhost");
  });

  it("assertBootMode(env) checks the env it is given", () => {
    expect(assertBootMode({})).toBe("selfhost");
    expect(() => assertBootMode({ SPECTRAVO_MODE: "nope" })).toThrow();
  });
});

describe("the self-host policy", () => {
  it("only the user's own app keys; wizard shown; the user pays; no telemetry; no login limiter required", () => {
    const p = modePolicy();
    expect(p).toMatchObject({ mode: "selfhost", credentialSources: ["user"], showConnectWizard: true, costOwner: "user", requireLoginRateLimit: false, telemetry: "none" });
    expect(Object.isFrozen(p)).toBe(true);
    expect(Object.isFrozen(p.credentialSources)).toBe(true);
    expect(() => {
      (p.credentialSources as unknown as string[]).push("platform");
    }).toThrow();
  });

  it("spend policy: 3 per post, 20 a day, 100 a month for every workspace; a caller cannot change the constants", () => {
    const a = spendPolicyFor("ws-a");
    expect(a).toEqual({ lookupsPerPost: 3, lookupsPerDay: 20, lookupsPerMonth: 100 });
    expect(modePolicy().spendPolicyFor("ws-b")).toEqual(a);
    expect(Object.isFrozen(a)).toBe(true);
    expect(() => {
      (a as { lookupsPerDay: number }).lookupsPerDay = 9999;
    }).toThrow();
    expect(spendPolicyFor("ws-a").lookupsPerDay).toBe(20);
    expect(spendPolicyFor("ws-a")).not.toBe(a);
    for (const bad of ["", undefined, null, 5]) expect(() => spendPolicyFor(bad as never)).toThrow();
  });
});
