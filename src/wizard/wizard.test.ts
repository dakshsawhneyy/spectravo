// B2: the X wizard's data, its two small checks and the generic step renderer. The steps are DATA (src/wizard/x.steps.ts); these tests pin what a reader
// must be able to rely on: 11 steps in order, nothing claims to have been walked, the right controls sit in the right steps, and the checklist never
// shows an unknown as a pass.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { X_STEPS, X_WIZARD } from "./x.steps";
import { CHECK_PASTED_NOTE, checkPasted, provenance, wizardHeader, xChecklist, type XCheckInput } from "./wizard-model";
import { checkPastedKey } from "@/lib/platform-apps";
import { ChecklistView, WizardSteps } from "@/components/wizard/wizard-steps";

const render = (el: React.ReactElement) => renderToStaticMarkup(el);

describe("the X steps (design 8b)", () => {
  it("are 11, numbered 1..11 without gaps, each with a title, a goal and at least one click", () => {
    expect(X_STEPS.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    for (const s of X_STEPS) {
      expect(s.title.length, `step ${s.n}`).toBeGreaterThan(3);
      expect(s.goal.length, `step ${s.n}`).toBeGreaterThan(10);
      expect(s.clicks.length, `step ${s.n}`).toBeGreaterThan(0);
    }
  });
  it("none claims to have been walked: every step says 'from X's docs, not yet walked' (button names are ASSUMED until a person has clicked through)", () => {
    for (const s of X_STEPS) {
      expect(s.lastWalked, `step ${s.n}`).toBeNull();
      expect(provenance(s, "X")).toBe("From X's docs, not yet walked: a button may be called something else.");
    }
  });
  it("the header is the design's sentence; a walked step shows its date", () => {
    expect(wizardHeader(X_WIZARD, "X")).toBe("Connect X: 11 steps, about 15 minutes. You only do this once.");
    expect(provenance({ ...X_STEPS[0], lastWalked: "2026-12-20" }, "X")).toBe("Last checked on 20 Dec 2026.");
  });
  it("the controls sit where the design puts them: copy at 8, keys at 9, Connect at 10, checklist at 11; nowhere else", () => {
    expect(X_STEPS.filter((s) => s.copy === "callback").map((s) => s.n)).toEqual([8]);
    expect(X_STEPS.filter((s) => s.paste).map((s) => s.n)).toEqual([9]);
    expect(X_STEPS.filter((s) => s.connect).map((s) => s.n)).toEqual([10]);
    expect(X_STEPS.filter((s) => s.checklist).map((s) => s.n)).toEqual([11]);
  });
  it("carry the facts that matter: credits and a spending limit (3), Pay-per-use + Production (4), Read and write (7), the exact callback (8), the 30 seconds (10)", () => {
    const text = (n: number) => JSON.stringify(X_STEPS[n - 1]);
    expect(text(3)).toMatch(/credits/);
    expect(text(3)).toMatch(/spending limit/);
    expect(text(4)).toMatch(/Pay-per-use/);
    expect(text(4)).toMatch(/Production/);
    expect(text(4)).toMatch(/client-not-enrolled/);
    expect(text(7)).toMatch(/Read and write/);
    expect(text(8)).toMatch(/identical, even a trailing slash/);
    expect(text(10)).toMatch(/30 seconds/);
  });
  it("the screenshot slots are exactly the seven of design 8a, each used once", () => {
    expect(X_STEPS.map((s) => s.image).filter(Boolean).sort()).toEqual(["x-01-console-signin", "x-03-billing-credits", "x-04-create-app-production", "x-06-user-auth-setup", "x-07-permissions-readwrite", "x-08-callback-field", "x-09-keys-and-tokens"]);
  });
  it("never promise an exact price or a cost-free step, and say 'about' for the credit minimum (D15: 'estimated', never 'exact')", () => {
    const all = JSON.stringify(X_STEPS);
    expect(all).not.toMatch(/\bexact (cost|price)\b/i);
    expect(all).toMatch(/about \$5/);
  });
});

describe("Check what I pasted", () => {
  const long = (c: string) => c.repeat(25);
  const cases: Array<[unknown, unknown, boolean, string]> = [
    [long("a"), long("b"), true, "two plain keys"],
    ["", long("b"), false, "empty id"],
    [long("a"), "   ", false, "blank secret"],
    [long("a"), `${long("b")} extra`, false, "space in the secret"],
    [`"${long("a")}"`, long("b"), false, "quotes around the id"],
    ["short", long("b"), false, "very short id"],
    [long("a"), "x".repeat(600), false, "far too long"],
    [long("a"), long("a"), false, "same text in both boxes"],
    [undefined, null, false, "not even strings"],
    [` ${long("a")}\n`, long("b"), true, "surrounding spaces are trimmed, not refused"],
  ];
  for (const [id, secret, ok, what] of cases) {
    it(`${what}: ${ok ? "ok" : "refused"}`, () => {
      const r = checkPasted("X", { clientId: id, clientSecret: secret });
      expect(r.ok).toBe(ok);
      expect(r.lines.every((l) => l.ok)).toBe(ok);
    });
  }
  it("never repeats the secret, or any part of the id, in its messages", () => {
    const secret = `Sec${"q".repeat(30)}Ret`;
    const r = checkPasted("X", { clientId: "abc def", clientSecret: `${secret} tail` });
    const all = r.lines.map((l) => l.text).join("\n");
    expect(all).not.toContain("Secq");
    expect(all).not.toContain("tail");
    expect(all).not.toContain("abc");
  });
  it("agrees with the server's own checkPastedKey on everything the server refuses (the server stays the authority)", () => {
    for (const v of ["", "  ", "has space", "has\nnewline", "q'uote", "a".repeat(513), "a".repeat(40), undefined, 5]) {
      if (checkPastedKey(v) !== null) expect(checkPasted("X", { clientId: v, clientSecret: "k".repeat(30) }).ok, JSON.stringify(v)).toBe(false);
    }
  });
  it("its note says plainly that it does not ask X", () => {
    expect(CHECK_PASTED_NOTE).toContain("does not ask X");
  });
});

describe("the checklist (design 8c)", () => {
  const base: XCheckInput = { connected: true, scopes: "tweet.read tweet.write users.read offline.access", accountLabel: "someone", lastCheck: { creditsUsd: 4.2, creditsCheckedAt: "3 min ago" } };
  const by = (i: XCheckInput) => Object.fromEntries(xChecklist(i).map((x) => [x.key, x]));
  it("all green when X said write, offline access, the account and credit", () => {
    const c = by(base);
    expect(Object.values(c).map((x) => x.state)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(c.credits.text).toContain("$4.20");
  });
  it("read-only permission is red and points at step 7", () => {
    const c = by({ ...base, scopes: "tweet.read users.read offline.access" });
    expect(c.write).toMatchObject({ state: "bad", fixStep: 7 });
  });
  it("no scope field (XA-05 refuted) is UNKNOWN, never a pass", () => {
    const c = by({ ...base, scopes: null });
    expect(c.write.state).toBe("unknown");
    expect(c.refresh.state).toBe("unknown");
  });
  it("no offline.access is red; credit 0 is red -> step 3; client-not-enrolled -> step 4; credit not checked is unknown", () => {
    expect(by({ ...base, scopes: "tweet.read tweet.write users.read" }).refresh.state).toBe("bad");
    expect(by({ ...base, lastCheck: { creditsUsd: 0 } }).credits).toMatchObject({ state: "bad", fixStep: 3 });
    expect(by({ ...base, lastCheck: { error: "client-not-enrolled" } }).credits).toMatchObject({ state: "bad", fixStep: 4 });
    expect(by({ ...base, lastCheck: null }).credits.state).toBe("unknown");
  });
  it("not connected: one unknown line pointing at step 10, nothing green", () => {
    expect(xChecklist({ ...base, connected: false })).toEqual([{ key: "connected", state: "unknown", text: "Not connected yet, so nothing has been checked.", fixStep: 10 }]);
  });
  it("the rendered list says 'none of this proves a post will work'", () => {
    const html = render(createElement(ChecklistView, { items: xChecklist(base) }));
    expect(html).toContain("None of this proves a post will work.");
    expect(html).toContain("✓");
  });
});

describe("the generic step renderer", () => {
  const cb = "http://127.0.0.1:3000/api/oauth/x/callback";
  const html = (over: Partial<Parameters<typeof WizardSteps>[0]> = {}) =>
    render(createElement(WizardSteps, { def: X_WIZARD, name: "X", callback: cb, openStep: 9, slots: { paste: createElement("div", { id: "PASTE" }), connect: createElement("div", { id: "CONNECT" }), checklist: createElement("div", { id: "CHECKLIST" }) }, ...over }));
  it("shows 11 steps, only the asked one open, and the header", () => {
    const h = html();
    expect((h.match(/<details/g) ?? []).length).toBe(11);
    expect((h.match(/<details open/g) ?? []).length).toBe(1);
    expect(h).toContain("Connect X: 11 steps, about 15 minutes. You only do this once.");
    expect(h.indexOf("<details open")).toBeGreaterThan(h.indexOf("Step 8."));
    expect(h.indexOf("<details open")).toBeLessThan(h.indexOf("Step 10."));
  });
  it("puts the callback with a Copy button in step 8, and each slot inside its own step", () => {
    const h = html();
    const at = (s: string) => h.indexOf(s);
    expect(h).toContain(`value="${cb}"`);
    expect(h).toContain(">Copy<");
    expect(at("Step 8.")).toBeLessThan(at(`value="${cb}"`));
    expect(at(`value="${cb}"`)).toBeLessThan(at("Step 9."));
    expect(at("Step 9.")).toBeLessThan(at('id="PASTE"'));
    expect(at('id="PASTE"')).toBeLessThan(at("Step 10."));
    expect(at("Step 10.")).toBeLessThan(at('id="CONNECT"'));
    expect(at('id="CONNECT"')).toBeLessThan(at("Step 11."));
    expect(at("Step 11.")).toBeLessThan(at('id="CHECKLIST"'));
  });
  it("with no callback it says so instead of showing an empty box; screenshot slots without a file show their alt text (text-only steps work)", () => {
    const h = html({ callback: null });
    expect(h).not.toContain("readOnly");
    expect(h).toContain("The callback address cannot be worked out yet");
    expect(h).toContain("[screenshot not added yet: The X developer console sign-in page]");
  });
  it("every step shows where its wording comes from, and the footer", () => {
    const h = html();
    expect((h.match(/not yet walked/g) ?? []).length).toBe(11);
    expect(h).toContain("If your screen looks different, the portal changed");
  });
});
