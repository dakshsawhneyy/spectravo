// S-193 L4: the privacy sentence must not promise more than the page's own policy does.
import { describe, expect, it } from "vitest";
import { PRIVACY_TEXT, TOOL_PAGE_POLICY } from "./privacy";

const directives = Object.fromEntries(TOOL_PAGE_POLICY.split(";").map((d) => d.trim().split(/\s+/)).map(([name, ...v]) => [name, v.join(" ")]));

describe("the privacy sentence stays inside the policy", () => {
  it("the policy restricts exactly what the sentence names: requests (connect-src), images (img-src), forms (form-action)", () => {
    expect(directives["connect-src"]).toBe("'self'");
    expect(directives["img-src"]).toBe("'self' data:");
    expect(directives["form-action"]).toBe("'none'");
    expect(PRIVACY_TEXT).toMatch(/block this page's requests, images and forms that go to any other site/);
  });

  it("it does not say the page 'talks to no other site' in general: scripts, styles, fonts and frames are not restricted by the policy", () => {
    expect(PRIVACY_TEXT).not.toMatch(/talk to any other site/i);
    expect(PRIVACY_TEXT).not.toMatch(/not to let it/i);
    for (const unrestricted of ["script-src", "style-src", "font-src", "frame-src", "default-src", "media-src"]) expect(directives[unrestricted], `${unrestricted} is not set`).toBeUndefined();
    expect(PRIVACY_TEXT).not.toMatch(/\b(scripts?|styles?|fonts?|frames?|videos?)\b/i);
  });

  it("every kind of thing the sentence says the browser blocks has a directive in the policy (a word without a directive fails)", () => {
    const needs: [RegExp, string][] = [
      [/requests?/i, "connect-src"],
      [/images?/i, "img-src"],
      [/forms?/i, "form-action"],
    ];
    for (const [word, directive] of needs) if (word.test(PRIVACY_TEXT)) expect(directives[directive], `${directive} backs "${word}"`).toBeDefined();
  });

  it("still says the true things: nowhere, no analytics, no ads, no cookies, no sign-up", () => {
    for (const w of ["stays in this tab", "sends it nowhere", "no analytics", "no ads", "sets no cookies", "No sign-up"]) expect(PRIVACY_TEXT).toContain(w);
  });
});
