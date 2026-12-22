// M5a A4: the LinkedIn wizard's data and its small checks. The steps are DATA (src/wizard/linkedin.steps.ts); these tests pin what a reader must be able
// to rely on: 8 steps in order, Company Page first, the scopes exactly as the provider asks, nothing claims to have been walked, nothing claims a
// LinkedIn behaviour that work/builder/a0-facts.md does not support, and the checklist never shows an unknown as a pass.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LINKEDIN_STEPS, LINKEDIN_WIZARD } from "./linkedin.steps";
import { checkPasted, checkPastedNote, ISSUES_URL, keyMix, keyMixText, linkedinChecklist, provenance, savedIdHint, WIZARD_FOOTER, WIZARD_FOOTER_BEFORE, wizardHeader, type LinkedInCheckInput } from "./wizard-model";
import { bannerItems, type BannerInput } from "@/lib/connections-banner";
import { RESTART_HELP, oldAddressBox } from "./address-note";
import { linkedinProvider } from "@/providers/linkedin";
import { ChecklistView, WizardSteps } from "@/components/wizard/wizard-steps";

const render = (el: React.ReactElement) => renderToStaticMarkup(el);
const allText = JSON.stringify(LINKEDIN_STEPS);

describe("the LinkedIn steps (design 8b, 8f)", () => {
  it("are 8, numbered 1..8 without gaps, each with a title, a goal and at least one click; the Company Page comes first", () => {
    expect(LINKEDIN_STEPS.map((s) => s.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    for (const s of LINKEDIN_STEPS) {
      expect(s.title.length, `step ${s.n}`).toBeGreaterThan(3);
      expect(s.goal.length, `step ${s.n}`).toBeGreaterThan(10);
      expect(s.clicks.length, `step ${s.n}`).toBeGreaterThan(0);
    }
    expect(LINKEDIN_STEPS[0].title).toMatch(/Company Page/);
    expect(LINKEDIN_STEPS[1].title).toMatch(/Create the app/);
    expect(LINKEDIN_STEPS[2].title).toMatch(/Verify/);
    expect(LINKEDIN_STEPS[3].title).toMatch(/products/);
  });
  it("the header is the design's sentence with the ESTIMATE of minutes", () => {
    expect(wizardHeader(LINKEDIN_WIZARD, "LinkedIn")).toBe("Connect LinkedIn: 8 steps, about 30 minutes. You only do this once.");
  });
  it("none claims to have been walked: every step says 'from LinkedIn's docs and reports, not yet walked' (L5: steps 1 and 3 hold reports)", () => {
    for (const s of LINKEDIN_STEPS) {
      expect(s.lastWalked, `step ${s.n}`).toBeNull();
      expect(provenance(s, "LinkedIn")).toBe("From LinkedIn's docs and reports, not yet walked: a button may be called something else.");
    }
  });
  it("the controls sit where the design puts them: copy at 5, keys at 6, Connect at 7, checklist at 8; nowhere else", () => {
    expect(LINKEDIN_STEPS.filter((s) => s.copy === "callback").map((s) => s.n)).toEqual([5]);
    expect(LINKEDIN_STEPS.filter((s) => s.paste).map((s) => s.n)).toEqual([6]);
    expect(LINKEDIN_STEPS.filter((s) => s.connect).map((s) => s.n)).toEqual([7]);
    expect(LINKEDIN_STEPS.filter((s) => s.checklist).map((s) => s.n)).toEqual([8]);
  });
  it("the scopes Spectravo ASKS for are exactly the provider's three, and the steps never tell the person to ask LinkedIn for anything else", () => {
    const asked = linkedinProvider.oauth!.scopes;
    expect(asked).toEqual(["openid", "profile", "w_member_social"]);
    expect(allText).not.toMatch(/w_organization_social|r_liteprofile|r_emailaddress|w_member_social_feed/);
    // the word "email" appears only in step 5's sentence about the list, and there it is said NOT to be asked for
    const withEmail = LINKEDIN_STEPS.filter((s) => /\bemail\b/i.test(JSON.stringify(s))).map((s) => s.n);
    expect(withEmail).toEqual([5]);
  });
  it("F1 (S-169): step 5 says the list must INCLUDE openid, profile and w_member_social; email may also be there and is fine; it never says 'exactly three' and never tells anyone to remove the sign-in product", () => {
    const step5 = LINKEDIN_STEPS[4];
    const sentence = step5.clicks.find((c) => /list of OAuth 2\.0 scopes/.test(c));
    expect(sentence, "the scope-list sentence of step 5").toBeDefined();
    // must include the three Spectravo asks for, in the provider's words
    expect(sentence).toContain(`must include ${linkedinProvider.oauth!.scopes.slice(0, 2).join(", ")} and ${linkedinProvider.oauth!.scopes[2]}`);
    // email: said to be allowed, to come with the sign-in product, and not asked for by Spectravo
    expect(sentence).toMatch(/may also (show|list) email/);
    expect(sentence).toMatch(/sign-in product/);
    expect(sentence).toMatch(/Spectravo never asks for it/);
    // it is what LinkedIn's documentation says (the Auth tab was never recorded in a0-facts), so it is labelled as that
    expect(sentence).toMatch(/LinkedIn's documentation says/);
    // the products NOT to add stay named
    expect(sentence).toMatch(/Do not add Advertising API, Community Management or any Marketing product/);
    // the old, wrong claims are gone from the whole step, clicks and ifYouSee alike
    const text5 = JSON.stringify([step5.goal, ...step5.clicks, ...step5.ifYouSee]);
    expect(text5).not.toMatch(/exactly three|exactly 3|only three|Add nothing else|nothing else/i);
    expect(text5).not.toMatch(/remove the product that added/i);
    expect(text5).not.toMatch(/did not ask for/i);
    // and the only thing step 5 may tell someone to remove is a product step 4 says not to request
    for (const line of step5.ifYouSee) {
      if (/remove/i.test(line)) expect(line).toMatch(/Advertising API|Community Management|Marketing/);
    }
    // no other step talks about the list
    for (const s of LINKEDIN_STEPS) if (s.n !== 5) expect(JSON.stringify(s)).not.toMatch(/list of OAuth 2\.0 scopes/);
  });
  it("F1: a missing scope on the list sends the person back to step 4 (openid or profile: the sign-in product; w_member_social: Share on LinkedIn)", () => {
    const lines = LINKEDIN_STEPS[4].ifYouSee.join("\n");
    expect(lines).toMatch(/openid or profile[^\n]*Sign In with LinkedIn using OpenID Connect/);
    expect(lines).toMatch(/w_member_social[^\n]*Share on LinkedIn/);
  });
  it("both products are named (4), the Advertising API is told NOT to be requested (4), the redirect must be identical even with a trailing slash (5)", () => {
    const text = (n: number) => JSON.stringify(LINKEDIN_STEPS[n - 1]);
    expect(text(4)).toContain("Share on LinkedIn");
    expect(text(4)).toContain("Sign In with LinkedIn using OpenID Connect");
    expect(text(4)).toMatch(/Do not request Advertising API/);
    expect(text(5)).toMatch(/identical, even a trailing slash/);
  });
  it("the screenshot slots are exactly the six of design 8a, each used once, and NO image file exists for any of them (no real screenshots, no private data)", () => {
    expect(LINKEDIN_STEPS.map((s) => s.image).filter(Boolean).sort()).toEqual(["li-01-company-page", "li-02-create-app", "li-03-verify-generate-url", "li-04-products-tab", "li-05-auth-redirect-field", "li-06-client-id-secret"]);
    for (const s of LINKEDIN_STEPS) if (s.image) expect(existsSync(`public/wizard/${s.image}.png`), s.image).toBe(false);
    // the two slots near a link or a key say how they are kept clean
    expect(LINKEDIN_STEPS[2].imageAlt).toMatch(/cropped out/);
    expect(LINKEDIN_STEPS[5].imageAlt).toMatch(/redrawn mock-up/);
  });
  it("step 6 tells the person not to screenshot or share the secret", () => {
    expect(JSON.stringify(LINKEDIN_STEPS[5])).toMatch(/Do not take a screenshot of the page with the secret/);
  });
  it("a0-facts honesty: every mention of 127.0.0.1 sits in a sentence that says it is not confirmed; no step says LinkedIn accepts or needs either address", () => {
    for (const s of LINKEDIN_STEPS) {
      for (const line of [...s.clicks, ...s.ifYouSee, s.goal]) {
        if (/127\.0\.0\.1|localhost/.test(line)) expect(line, `step ${s.n}`).toMatch(/not yet confirmed/);
      }
    }
    expect(allText).not.toMatch(/(?<!whether )LinkedIn (accepts|needs|requires) (a )?(127|localhost)/);
  });
  it("the 60 days are 'about' and 'according to LinkedIn's documentation'; renewing is 'as far as we know', never a flat promise", () => {
    const step8 = JSON.stringify(LINKEDIN_STEPS[7]);
    expect(step8).toMatch(/about 60 days, according to LinkedIn's documentation/);
    expect(step8).toMatch(/as far as we know/);
    expect(allText).not.toMatch(/\bexactly 60\b/);
  });
  it("things people only REPORT are worded as reports (Company Page, verification before products); the labels of the notes never appear on screen", () => {
    expect(LINKEDIN_STEPS[0].goal).toMatch(/reported/);
    expect(LINKEDIN_STEPS[2].goal).toMatch(/People report/);
    expect(allText).not.toMatch(/VERIFIED|ASSUMED|REPORTED|UNKNOWN|INFERENCE/);
  });
  it("plain words: none of the engineer's words reach the person", () => {
    expect(allText).not.toMatch(/\b(PKCE|JWT|bearer|endpoint|HTTP|JSON|header|refresh token|access token|payload)\b/i);
  });
  it("never promises a cost-free or guaranteed result, and says nothing posts during the wizard", () => {
    expect(allText).toMatch(/Nothing here sends a post/);
    expect(allText).not.toMatch(/guarantee|always works|never fails/i);
  });
});

describe("Check what I pasted, for LinkedIn", () => {
  const long = (c: string) => c.repeat(20);
  it("accepts two plain keys, refuses empty / spaces / quotes / the same text twice, and names the Auth tab", () => {
    expect(checkPasted("LinkedIn", { clientId: long("a"), clientSecret: long("b") }).ok).toBe(true);
    const empty = checkPasted("LinkedIn", { clientId: "", clientSecret: long("b") }).lines[0].text;
    expect(empty).toContain("Paste it from the Auth tab of your LinkedIn app.");
    expect(empty).not.toContain("X's");
    expect(checkPasted("LinkedIn", { clientId: long("a"), clientSecret: `${long("b")} x` }).ok).toBe(false);
    expect(checkPasted("LinkedIn", { clientId: long("a"), clientSecret: long("a") }).ok).toBe(false);
  });
  it("its note says plainly that it does not ask LinkedIn; the X note is unchanged", () => {
    expect(checkPastedNote("LinkedIn")).toBe("This only looks at what you typed. It does not ask LinkedIn: your keys are only tried when you press Connect.");
    expect(checkPastedNote("X")).toContain("X cannot check keys until you log in");
  });
  it("never repeats the secret in its answers, whatever is wrong", () => {
    const secret = ["Zq", "Rt-q9", "w8e7r6"].join("");
    const all = checkPasted("LinkedIn", { clientId: "tiny", clientSecret: `${secret} tail` }).lines.map((l) => l.text).join("\n");
    expect(all).not.toContain("ZqRt");
    expect(all).not.toContain("tail");
  });
});

describe("L3 (S-169): a doubled or swapped paste, and how a saved Client ID is named", () => {
  const saved = { clientId: "86abcdEFGH1234", clientSecret: ["Sec", "-9fK2xQ7v", "LmZ4wR8t"].join("") };
  // secret-shaped values are joined at run time: a literal of this shape in a file is flagged by the repo's secret scan (rule spectravo-client-secret-assignment)
  const NEW_SECRET = ["another", "-new", "-secret", "-9"].join("");
  const REGEN_SECRET = ["regenerated", "-secret", "-1"].join("");
  it("keyMix: the same text in both boxes (trimmed) is 'same', with or without saved keys", () => {
    expect(keyMix({ clientId: "abcdefghij", clientSecret: "abcdefghij" }, null)).toBe("same");
    expect(keyMix({ clientId: "  abcdefghij ", clientSecret: "abcdefghij\n" }, saved)).toBe("same");
  });
  it("keyMix: a box holding the OTHER saved key is 'swapped' (either box); two new keys, or the saved pair again, are fine", () => {
    expect(keyMix({ clientId: saved.clientSecret, clientSecret: "86newnewnew99" }, saved)).toBe("swapped");
    expect(keyMix({ clientId: "86newnewnew99", clientSecret: saved.clientId }, saved)).toBe("swapped");
    expect(keyMix({ clientId: ` ${saved.clientSecret} `, clientSecret: saved.clientId }, saved)).toBe("swapped");
    expect(keyMix({ clientId: "86newnewnew99", clientSecret: NEW_SECRET }, saved)).toBeNull();
    expect(keyMix({ clientId: saved.clientId, clientSecret: saved.clientSecret }, saved)).toBeNull();
    expect(keyMix({ clientId: saved.clientId, clientSecret: REGEN_SECRET }, saved)).toBeNull();
    expect(keyMix({ clientId: "86newnewnew99", clientSecret: NEW_SECRET }, null)).toBeNull();
  });
  it("keyMix: an empty or missing box is not a mix (the other checks refuse it)", () => {
    expect(keyMix({ clientId: "", clientSecret: "" }, saved)).toBeNull();
    expect(keyMix({ clientId: undefined, clientSecret: undefined }, null)).toBeNull();
    expect(keyMix({ clientId: 5, clientSecret: 5 }, null)).toBeNull();
  });
  it("keyMixText: two plain sentences, and null for anything else, whatever the address bar said", () => {
    expect(keyMixText("same")).toMatch(/^The Client ID and the Client Secret you pasted are the same text, so nothing was saved\./);
    expect(keyMixText("swapped")).toMatch(/Client Secret was pasted in the Client ID box/);
    for (const w of [undefined, "", "other", "<script>alert(1)</script>", "SAME", ["same"], 1]) expect(keyMixText(w)).toBeNull();
  });
  it("savedIdHint: a long ID says its first four characters and its length; a short one only its length; never the whole value", () => {
    expect(savedIdHint("86abcdEFGH1234")).toBe("starts 86ab, 14 characters");
    expect(savedIdHint("short-id-7")).toBe("10 characters");
    expect(savedIdHint("12345678901")).toBe("11 characters");
    expect(savedIdHint("123456789012")).toBe("starts 1234, 12 characters");
    for (const v of ["86abcdEFGH1234", "x".repeat(60), "short"]) expect(savedIdHint(v)).not.toContain(v);
  });
  it("the connect page never pre-fills the Client ID box (source guard)", () => {
    const page = readFileSync("src/app/connect/[platform]/page.tsx", "utf8");
    expect(page).not.toMatch(/defaultValue=\{app/);
    expect(page).not.toMatch(/<input id="cid"[^>]*value=/);
  });
});

describe("L5 (S-169): wording and claims", () => {
  const step6 = JSON.stringify(LINKEDIN_STEPS[5]);
  it("regenerating the secret is something people REPORT (no LinkedIn source, a0-facts is silent): it is not stated as LinkedIn's rule", () => {
    expect(step6).toMatch(/People report that regenerating the secret makes the old one stop working/);
    expect(step6).not.toMatch(/If you regenerate the secret, the old one stops working/);
  });
  it("steps 1 and 3 say 'reported' / 'people report', and the line under every LinkedIn step says docs AND reports; X's line is unchanged", () => {
    expect(LINKEDIN_STEPS[0].goal).toMatch(/reported/);
    expect(LINKEDIN_STEPS[2].goal).toMatch(/People report/);
    for (const s of LINKEDIN_STEPS) expect(provenance(s, "LinkedIn")).toMatch(/^From LinkedIn's docs and reports, not yet walked/);
    expect(provenance({ ...LINKEDIN_STEPS[0], lastWalked: null }, "X")).toBe("From X's docs, not yet walked: a button may be called something else.");
    expect(provenance({ ...LINKEDIN_STEPS[0], lastWalked: "2027-03-05" }, "LinkedIn")).toBe("Last checked on 5 Mar 2027.");
  });
  it("'tell us' leads somewhere: step 5 points at the link at the bottom, and the footer HAS the link, to the issues page of the repository install.sh clones", () => {
    expect(JSON.stringify(LINKEDIN_STEPS[4])).toMatch(/tell us \(use the link at the bottom of this page\)/);
    expect(JSON.stringify(LINKEDIN_STEPS[4])).not.toMatch(/see the note at the bottom/);
    const html = renderToStaticMarkup(createElement(WizardSteps, { def: LINKEDIN_WIZARD, name: "LinkedIn", callback: null, openStep: 1 }));
    expect(html).toContain(`<a href="${ISSUES_URL}" rel="noreferrer">open an issue on the project&#x27;s GitHub page</a>`);
    expect(html).toContain(WIZARD_FOOTER_BEFORE);
    const repo = /REPO_URL="\$\{SPECTRAVO_REPO:-([^}]+)\}"/.exec(readFileSync("install.sh", "utf8"))?.[1];
    expect(repo, "the official repository address in install.sh").toBeDefined();
    expect(ISSUES_URL).toBe(`${repo!.replace(/\.git$/, "")}/issues`);
    expect(WIZARD_FOOTER).toBe("If your screen looks different, the portal changed: tell us (open an issue on the project's GitHub page).");
  });
  it("'restart Spectravo' comes with its command", () => {
    expect(RESTART_HELP).toBe("To restart Spectravo after changing .env, run this in the folder where you installed it: docker compose up -d");
  });
  it("the banner for a login that LinkedIn refused, or that stopped some other way, does not say it 'ended'; one whose date passed does", () => {
    const now = new Date("2027-02-10T10:00:00Z");
    const one = (o: Partial<BannerInput>) => bannerItems([{ platform: "linkedin", status: "expired", hardExpiresAt: new Date("2027-02-20T10:00:00Z"), pausedPosts: 0, ...o }], now, "Asia/Kolkata")[0].text;
    expect(one({ statusReason: "token_rejected" })).toBe("LinkedIn stopped accepting your login. Reconnect to carry on.");
    expect(one({ status: "revoked", statusReason: null })).toBe("Your LinkedIn login stopped working. Reconnect to carry on.");
    expect(one({ status: "revoked", hardExpiresAt: null })).toBe("Your LinkedIn login stopped working. Reconnect to carry on.");
    expect(one({ hardExpiresAt: new Date("2027-02-01T10:00:00Z"), statusReason: "token_expired" })).toBe("Your LinkedIn login has ended. Reconnect to carry on.");
    expect(one({ statusReason: "token_rejected", pausedPosts: 2 })).toBe("LinkedIn stopped accepting your login. 2 posts are paused and waiting for it. Reconnect to carry on.");
    // the same three cases the Settings card tells (src/lib/settings-view.ts)
    expect(one({ statusReason: "token_rejected" })).not.toMatch(/ended/);
  });
});

describe("the LinkedIn checklist (design 8c)", () => {
  const base: LinkedInCheckInput = { connected: true, scopes: "openid,profile,w_member_social", accountLabel: "Asha Rao", hardExpiresAt: new Date("2027-02-01T08:50:00Z"), timeZone: "Asia/Kolkata" };
  const by = (i: LinkedInCheckInput) => Object.fromEntries(linkedinChecklist(i).map((x) => [x.key, x]));
  it("all green when LinkedIn said w_member_social (comma or space separated), gave a name and an end date; the end date is in the person's zone", () => {
    const c = by(base);
    expect(Object.values(c).map((x) => x.state)).toEqual(["ok", "ok", "ok", "ok"]);
    expect(c.expiry.text).toContain("Mon, 1 Feb 2027, 14:20 IST");
    expect(by({ ...base, scopes: "openid profile w_member_social" }).write.state).toBe("ok");
  });
  it("no scope words from LinkedIn: 'not proven' (unknown), never a pass", () => {
    expect(by({ ...base, scopes: null }).write).toMatchObject({ state: "unknown", fixStep: 4 });
  });
  it("scope words without w_member_social: red, points at step 4", () => {
    expect(by({ ...base, scopes: "openid,profile" }).write).toMatchObject({ state: "bad", fixStep: 4 });
  });
  it("a prefix of the word is not the word (w_member_social_extra is not w_member_social)", () => {
    expect(by({ ...base, scopes: "openid,profile,w_member_social_extra" }).write.state).toBe("bad");
  });
  it("no name, or the 'LinkedIn member' stand-in, is unknown; no end date is unknown", () => {
    expect(by({ ...base, accountLabel: null }).account.state).toBe("unknown");
    expect(by({ ...base, accountLabel: "LinkedIn member" }).account.state).toBe("unknown");
    expect(by({ ...base, hardExpiresAt: null }).expiry.state).toBe("unknown");
  });
  it("not connected: one unknown line pointing at step 7; a login that stopped is ONE red line and no green one", () => {
    expect(linkedinChecklist({ ...base, connected: false })).toEqual([{ key: "connected", state: "unknown", text: "Not connected yet, so nothing has been checked.", fixStep: 7 }]);
    for (const status of ["expired", "revoked"]) {
      const c = linkedinChecklist({ ...base, status });
      expect(c).toHaveLength(1);
      expect(c[0]).toMatchObject({ key: "token", state: "bad", fixStep: 7 });
      expect(c.some((x) => x.state === "ok")).toBe(false);
    }
    expect(linkedinChecklist({ ...base, status: "active" })).toHaveLength(4);
  });
  it("rendered: a hostile name is text, and the last line says none of this proves a post will work", () => {
    const html = render(createElement(ChecklistView, { items: linkedinChecklist({ ...base, accountLabel: "<img src=x onerror=alert(1)>" }) }));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("None of this proves a post will work.");
  });
});

describe("28: the generic renderer with the LinkedIn steps (what a browser without scripts gets)", () => {
  const cb = "http://127.0.0.1:3000/api/oauth/linkedin/callback";
  const html = (callback: string | null = cb) =>
    render(createElement(WizardSteps, { def: LINKEDIN_WIZARD, name: "LinkedIn", callback, openStep: 5, slots: { paste: createElement("div", { id: "PASTE" }), connect: createElement("div", { id: "CONNECT" }), checklist: createElement("div", { id: "CHECKLIST" }) } }));
  it("8 steps, only the asked one open, the callback with a Copy button in step 5, each form inside its own step", () => {
    const h = html();
    expect((h.match(/<details/g) ?? []).length).toBe(8);
    expect((h.match(/<details open/g) ?? []).length).toBe(1);
    const at = (s: string) => h.indexOf(s);
    expect(h).toContain(`value="${cb}"`);
    expect(h).toContain(">Copy<");
    expect(at("Step 5.")).toBeLessThan(at(`value="${cb}"`));
    expect(at(`value="${cb}"`)).toBeLessThan(at("Step 6."));
    expect(at("Step 6.")).toBeLessThan(at('id="PASTE"'));
    expect(at('id="PASTE"')).toBeLessThan(at("Step 7."));
    expect(at("Step 7.")).toBeLessThan(at('id="CONNECT"'));
    expect(at('id="CONNECT"')).toBeLessThan(at("Step 8."));
    expect(at("Step 8.")).toBeLessThan(at('id="CHECKLIST"'));
  });
  it("with no callback it says so instead of showing an empty box; the slots show their alt text (text-only steps work)", () => {
    const h = html(null);
    expect(h).not.toContain("readOnly");
    expect(h).toContain("The callback address cannot be worked out yet");
    expect(h).toContain("[screenshot not added yet: The LinkedIn Company Page form, filled in]");
  });
});

describe("the older-address box (D11, 4c: existing installs)", () => {
  it("shows the three lines for http://localhost:<port> and names the new address with the same port", () => {
    const b = oldAddressBox("http://localhost:3000", "LinkedIn")!;
    expect(b.lines).toHaveLength(3);
    expect(b.lines[0]).toContain("APP_BASE_URL=http://127.0.0.1:3000");
    expect(b.lines[1]).toContain("docker compose up -d");
    expect(b.lines[2]).toContain("http://127.0.0.1:3000");
    expect(b.lines[2]).toContain("sign in once more");
    expect(oldAddressBox("http://localhost:3100/", "LinkedIn")!.lines[0]).toContain("http://127.0.0.1:3100");
  });
  it("says for LinkedIn that 127.0.0.1 is not confirmed (a0-facts F19), and for X names X's documentation; both say the data stays", () => {
    expect(oldAddressBox("http://localhost:3000", "LinkedIn")!.why).toMatch(/not confirmed yet/);
    expect(oldAddressBox("http://localhost:3000", "X")!.why).toMatch(/X's documentation/);
    for (const p of ["X", "LinkedIn"]) expect(oldAddressBox("http://localhost:3000", p)!.why).toContain("saved logins are not touched");
  });
  it("no box for 127.0.0.1, https, another host, unset or garbage", () => {
    for (const v of ["http://127.0.0.1:3000", "https://localhost:3000", "https://spectravo.example.com", "http://192.168.1.5:3000", "", undefined, null, "nonsense", "http://localhost:3000/path"]) {
      expect(oldAddressBox(v as string | undefined | null, "LinkedIn"), String(v)).toBeNull();
    }
  });
});

describe("what the page and its components must keep doing (read from the source: these are React parts a node test cannot click)", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  const page = read("src/app/connect/[platform]/page.tsx");
  it("the page picks the wizard and the checklist by platform, and renders Check what I pasted for both", () => {
    expect(page).toContain("const def = isX ? X_WIZARD : LINKEDIN_WIZARD;");
    expect(page).toContain("linkedinChecklist({");
    expect(page).toContain("xChecklist({");
    expect(page).toContain('<CheckPasted name={name} idBox="cid" secretBox="csec" />');
  });
  it("the Client Secret box stays write-only (a password box with no value) and the keys form posts one FormData", () => {
    expect(page).toMatch(/id="csec"[^>]*type="password"/);
    expect(page).not.toMatch(/id="csec"[^>]*defaultValue/);
    expect(page).not.toMatch(/id="csec"[^>]*\bvalue=/);
  });
  it("the page never builds the callback from the request: it comes from redirectUriFor(guard.base, platform)", () => {
    expect(page).toContain("redirectUriFor(guard.base, platform)");
    expect(page).not.toMatch(/callback = .*host/i);
  });
});
