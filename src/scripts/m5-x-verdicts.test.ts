// Golden tests for scripts/lib/m5-x-verdicts.mjs: the rule that turns what the live runner SAW into "confirmed / refuted / not tested" for each X assumption,
// and the two text-matcher functions. Pure functions, no network. Each row says: given these observations, this verdict. A wrong rule shows up as a wrong row.
import { describe, expect, it } from "vitest";
import { CHECKS, VERDICTS, maskOurs, maskTimeline, parseUsd, sameText, shapeOf, unescapeHtml } from "../../scripts/lib/m5-x-verdicts.mjs";
import { X_ASSUMPTIONS } from "@/platforms/x/assumptions";

type Obs = Record<string, unknown>;
const v = (check: string, o: Obs) => (VERDICTS as Record<string, (o: Obs) => { status: string; evidence: string }>)[check](o);
const created = (extra: Obs = {}) => ({ outcome: "created", http_status: 201, idOk: true, textOk: true, ...extra });

describe("the verdict table", () => {
  it("has exactly one verdict per assumption of src/platforms/x/assumptions.json, and a verdict never throws on an empty observation set", () => {
    expect([...CHECKS].sort()).toEqual(X_ASSUMPTIONS.map((a) => a.check).sort());
    for (const c of CHECKS) {
      const r = v(c, {});
      expect(["confirmed", "refuted", "not tested"], c).toContain(r.status);
      expect(r.evidence.length, c).toBeGreaterThan(5);
    }
    for (const c of CHECKS) expect(v(c, {}).status, `${c} on nothing`).toBe("not tested");
  });

  const rows: Array<[string, Obs, "confirmed" | "refuted" | "not tested"]> = [
    // XA-01 / XA-02: what X2 and X3 cost, typed number first, balance second
    ["bare_domain_billing", { posts: { X2: created() }, usage: { X2: 0.2 } }, "confirmed"],
    ["bare_domain_billing", { posts: { X2: created() }, usage: { X2: 0.015 } }, "refuted"],
    ["bare_domain_billing", { posts: { X2: created() }, usage: { X2: 0.08 } }, "refuted"],
    ["bare_domain_billing", { posts: { X2: created() }, balance: { X2: { before: 5, after: 4.8 } } }, "confirmed"],
    ["bare_domain_billing", { posts: { X2: created() }, balance: { X2: { before: 5, after: 4.985 } } }, "refuted"],
    ["bare_domain_billing", { posts: { X2: created() } }, "not tested"],
    // S-151 F4: a balance (or a Usage number) that did not move is a LAGGING number, never a measured "$0" and never a verdict
    ["bare_domain_billing", { posts: { X2: created() }, balance: { X2: { before: 5, after: 5 } } }, "not tested"],
    ["bare_domain_billing", { posts: { X2: created() }, usage: { X2: 0 } }, "not tested"],
    ["bare_domain_billing", { posts: { X2: created() }, usage: { X2: 0.01 } }, "not tested"],
    ["bare_domain_billing", { posts: { X2: created() }, balance: { X2: { before: 5, after: 4.97 } } }, "not tested"], // between: a half-caught-up sum, not $0.015 and not $0.200
    ["bare_domain_billing", { posts: { X2: created() }, balance: { X2: { before: 5, after: 4.6 } } }, "not tested"], // two bills seen at once ($0.400)
    ["bare_domain_billing", { posts: { X2: created() }, usage: { X2: 0.03 } }, "refuted"], // a typed number is a measurement: neither price
    ["bare_domain_billing", { posts: { X2: created() }, usage: { X2: 0.016 } }, "refuted"], // about $0.015: the plain price applies
    ["bare_domain_billing", { posts: { X2: created() }, usage: { X2: 0 }, balance: { X2: { before: 5, after: 4.8 } } }, "not tested"], // the typed number wins, and it is below the plain price
    ["bare_domain_billing", { posts: { X2: created() }, usage: { X2: 0.2 }, balance: { X2: { before: 5, after: 5 } } }, "confirmed"], // typed number right, balance late: still confirmed
    ["bare_domain_billing", { posts: { X2: { outcome: "unknown" } }, usage: { X2: 0.2 } }, "not tested"],
    ["https_link_billing", { posts: { X3: created() }, usage: { X3: 0.2 } }, "confirmed"],
    ["https_link_billing", { posts: { X3: created() }, usage: { X3: 0.015 } }, "refuted"],
    ["https_link_billing", { posts: {} }, "not tested"],
    ["https_link_billing", { posts: { X3: created() }, balance: { X3: { before: 5, after: 5 } } }, "not tested"],
    ["https_link_billing", { posts: { X3: created() }, usage: { X3: 0 } }, "not tested"],
    ["https_link_billing", { posts: { X3: created() }, balance: { X3: { before: 5, after: 4.6 } } }, "not tested"], // X2's late bill and X3's together: $0.400 is not the link price
    ["https_link_billing", { posts: { X3: created() }, balance: { X3: { before: 5, after: 4.8 } } }, "confirmed"],
    // XA-03 single use
    ["refresh_single_use", { old_refresh: { status: 400, error: "invalid_grant" } }, "confirmed"],
    ["refresh_single_use", { old_refresh: { status: 401 } }, "confirmed"],
    ["refresh_single_use", { old_refresh: { status: 200 } }, "refuted"],
    ["refresh_single_use", { old_refresh: { status: 503 } }, "not tested"],
    ["refresh_single_use", { old_refresh: { skipped: "you did not type y" } }, "not tested"],
    // XA-04 shape
    ["refresh_shape", { refresh: { status: 200, hasAccess: true, hasNewRefresh: true, newRefreshDiffers: true, expiresIn: 7200 } }, "confirmed"],
    ["refresh_shape", { refresh: { status: 200, hasAccess: true, hasNewRefresh: true, newRefreshDiffers: false, expiresIn: 7200 } }, "refuted"],
    ["refresh_shape", { refresh: { status: 200, hasAccess: true, hasNewRefresh: false, newRefreshDiffers: false, expiresIn: 7200 } }, "refuted"],
    ["refresh_shape", { refresh: { status: 200, hasAccess: true, hasNewRefresh: true, newRefreshDiffers: true, expiresIn: null } }, "refuted"],
    ["refresh_shape", { refresh: { status: 400 } }, "refuted"],
    ["refresh_shape", { refresh: { status: 401 } }, "refuted"],
    // S-151 F3: credit, permission, rate limit and server errors say nothing about the shape of a refresh answer
    ["refresh_shape", { refresh: { status: 402 } }, "not tested"],
    ["refresh_shape", { refresh: { status: 403 } }, "not tested"],
    ["refresh_shape", { refresh: { status: 429 } }, "not tested"],
    ["refresh_shape", { refresh: { status: 500 } }, "not tested"],
    ["refresh_shape", { refresh: { status: 503 } }, "not tested"],
    ["refresh_shape", { refresh: { skipped: "no client" } }, "not tested"],
    // XA-05 scope field, XA-06 host
    ["token_scope_field", { token_file: { scope_field_present: true, scope: "tweet.read tweet.write users.read offline.access" } }, "confirmed"],
    ["token_scope_field", { token_file: { scope_field_present: false, scope: null } }, "refuted"],
    ["token_scope_field", { token_file: { scope_field_present: true, scope: "tweet.read users.read" } }, "not tested"],
    ["callback_host", { token_file: { redirect_host: "127.0.0.1" } }, "confirmed"],
    ["callback_host", { token_file: { redirect_host: "localhost" } }, "not tested"],
    // XA-07 / 08
    ["post_shape", { posts: { X1: created() } }, "confirmed"],
    ["post_shape", { posts: { X1: created({ idOk: false }) } }, "refuted"],
    ["post_shape", { posts: { X1: { outcome: "unknown", http_status: 201, idOk: true, textOk: false } } }, "refuted"],
    ["post_shape", { posts: { X1: { outcome: "unknown", http_status: null } } }, "not tested"],
    ["post_url_form", { link_opens: true }, "confirmed"],
    ["post_url_form", { link_opens: false }, "refuted"],
    ["post_url_form", {}, "not tested"],
    // XA-09, XA-10
    ["credits_shape", { credits: { status: 200, where: "data", fieldsPresent: true, valueType: "number" } }, "confirmed"],
    ["credits_shape", { credits: { status: 200, where: "top", fieldsPresent: true, valueType: "string" } }, "confirmed"],
    ["credits_shape", { credits: { status: 200, where: null, fieldsPresent: false, valueType: "nothing" } }, "refuted"],
    ["credits_shape", { credits: { status: 404 } }, "refuted"],
    // XA-10: "did not move" proves "free" only when the balance is known to move at all in this run (S-151 F4)
    ["credits_call_cost", { credits_a: 4.5, credits_b: 4.5 }, "not tested"],
    ["credits_call_cost", { credits_a: 4.5, credits_b: 4.5, balance: { X2: { before: 4.5, after: 4.5 } } }, "not tested"],
    ["credits_call_cost", { credits_a: 4.5, credits_b: 4.5, balance: { X2: { before: 4.5, after: 4.3 } } }, "confirmed"],
    ["credits_call_cost", { credits_a: 4.5, credits_b: 4.495 }, "refuted"],
    ["credits_call_cost", { credits_a: 4.5, credits_b: null }, "not tested"],
    // XA-11..13 duplicate
    ["refused_bills", { posts: { X4: { http_status: 403 } }, usage: { X4: 0 } }, "confirmed"], // only a typed number confirms "not billed"
    ["refused_bills", { posts: { X4: { http_status: 403 } }, usage: { X4: 0.015 } }, "refuted"],
    ["refused_bills", { posts: { X4: { http_status: 403 } }, balance: { X4: { before: 4, after: 4 } } }, "not tested"], // S-151 F4: a balance that did not move may be late
    ["refused_bills", { posts: { X4: { http_status: 403 } }, balance: { X4: { before: 4, after: 3.985 } } }, "refuted"],
    ["refused_bills", { posts: { X4: { http_status: 403 } }, credits_call_usd: 0.005, balance: { X4: { before: 4, after: 3.995 } } }, "not tested"], // the credit read's own price is taken off: nothing left, which is not proof
    ["refused_bills", { posts: { X4: { http_status: 403 } }, usage: { X4: 0.005 } }, "not tested"], // between nothing and one plain post
    ["refused_bills", { posts: { X4: { http_status: 403 } }, usage: { X4: 0 }, balance: { X4: { before: 4, after: 3.985 } } }, "confirmed"], // the typed number wins
    ["refused_bills", { posts: { X4: { http_status: 201 } }, usage: { X4: 0.015 } }, "not tested"],
    // S-151 F13: only a 403 whose words name a duplicate confirms the duplicate filter; any other 403 may be a permission or an account limit
    ["duplicate_403", { posts: { X4: { http_status: 403, title: "Forbidden", detail: "You are not allowed to create a Tweet with duplicate content." } } }, "confirmed"],
    ["duplicate_403", { posts: { X4: { http_status: 403 } } }, "not tested"],
    ["duplicate_403", { posts: { X4: { http_status: 403, title: "Forbidden", detail: "You are not permitted to perform this action." } } }, "not tested"],
    ["duplicate_403", { posts: { X4: { http_status: 201 } } }, "refuted"],
    ["duplicate_403", { posts: { X4: { http_status: 400 } } }, "refuted"],
    ["duplicate_403", { posts: {} }, "not tested"],
    ["duplicate_body", { posts: { X4: { http_status: 403, title: "Forbidden", detail: "You are not allowed to create a Tweet with duplicate content." } } }, "confirmed"],
    ["duplicate_body", { posts: { X4: { http_status: 403, title: "Forbidden", detail: "You are not allowed to create this Tweet." } } }, "refuted"],
    ["duplicate_body", { posts: { X4: { http_status: 201 } } }, "not tested"],
    // XA-14..17 timeline
    ["timeline_text_match", { x3_read: { status: 200, found: true, equal: true, rawAmp: true, rawTco: true, entityUrls: 1 } }, "confirmed"],
    ["timeline_text_match", { x3_read: { status: 200, found: true, equal: false, rawAmp: false, rawTco: true, entityUrls: 1 } }, "refuted"],
    ["timeline_text_match", { x3_read: { status: 200, found: false } }, "not tested"],
    ["timeline_text_match", { x3_read: { status: 400 } }, "refuted"],
    ["timeline_lookback", { lookback: { status: 200, count: 4, newestFirst: true, allInWindow: true, hasAllOnline: true } }, "confirmed"],
    ["timeline_lookback", { lookback: { status: 200, count: 4, newestFirst: false, allInWindow: true, hasAllOnline: true } }, "refuted"],
    ["timeline_lookback", { lookback: { status: 200, count: 4, newestFirst: true, allInWindow: false, hasAllOnline: true } }, "refuted"],
    ["timeline_lookback", { lookback: { status: 200, count: 4, newestFirst: true, allInWindow: true, hasAllOnline: false } }, "refuted"],
    ["timeline_lookback", { lookback: { status: 200, count: 6, newestFirst: true, allInWindow: true, hasAllOnline: true } }, "refuted"],
    ["timeline_lookback", { lookback: { status: 400, detail: "x" } }, "refuted"],
    ["end_time_accepted", { end_time: { status: 200 } }, "confirmed"],
    ["end_time_accepted", { end_time: { status: 400, detail: "end_time must be in the past" } }, "refuted"],
    ["end_time_accepted", {}, "not tested"],
    ["timeline_lag", { lag: { firstSeenS: 10, lastPollS: 10, polls: 1 } }, "confirmed"],
    ["timeline_lag", { lag: { firstSeenS: 120, lastPollS: 120, polls: 5 } }, "confirmed"],
    ["timeline_lag", { lag: { firstSeenS: 300, lastPollS: 300, polls: 6 } }, "refuted"],
    ["timeline_lag", { lag: { firstSeenS: null, lastPollS: 300, polls: 6 } }, "refuted"],
    ["timeline_lag", {}, "not tested"],
    // XA-18..21
    ["delete_price", { deletes: [{ ok: true, usd: 0.01 }, { ok: true, usd: 0.01 }] }, "confirmed"],
    ["delete_price", { deletes: [{ ok: true, usd: 0.005 }] }, "refuted"],
    ["delete_price", { deletes: [{ ok: true, usd: 0.01 }, { ok: true, usd: 0.005 }] }, "refuted"],
    ["delete_price", { deletes: [{ ok: true, usd: null }] }, "not tested"],
    ["delete_price", { deletes: [{ ok: false, usd: 0.01 }] }, "not tested"],
    ["owned_read_price", { usage: { X1: 0.016 }, x1_returned: 1 }, "confirmed"],
    ["owned_read_price", { usage: { X1: 0.02 }, x1_returned: 1 }, "refuted"],
    ["owned_read_price", { usage: { X1: 0.018 }, x1_returned: 3 }, "confirmed"],
    ["owned_read_price", { usage: { X1: 0.03 }, x1_returned: 3 }, "refuted"],
    ["owned_read_price", { usage: { X1: 0.015 }, x1_returned: 0 }, "not tested"],
    ["owned_read_price", { x1_returned: 2 }, "not tested"],
    ["revoke_works", { revoke: { ran: true, proven: true } }, "confirmed"],
    ["revoke_works", { revoke: { ran: true, proven: false, line: "revoke NOT CONFIRMED" } }, "refuted"],
    ["revoke_works", {}, "not tested"],
    ["users_me_shape", { users_me: { status: 200, hasId: true, hasUsername: true } }, "confirmed"],
    ["users_me_shape", { users_me: { status: 200, hasId: true, hasUsername: false } }, "refuted"],
    ["users_me_shape", { users_me: { status: 403 } }, "refuted"],
  ];
  rows.forEach(([check, obs, want], i) => {
    it(`${check} #${i}: ${JSON.stringify(obs).slice(0, 90)} -> ${want}`, () => {
      expect(v(check, obs).status).toBe(want);
    });
  });
});

describe("the text matcher (XA-14)", () => {
  const ours = "Spectravo test X3 & <ok> https://example.com/b0";
  it("unescapes only & < >", () => {
    expect(unescapeHtml("a &amp; b &lt;c&gt; &quot;d&quot; &amp;amp;")).toBe("a & b <c> &quot;d&quot; &amp;");
  });
  it("our text and X's rendering are equal once links are masked and the escapes undone; a changed word is not equal", () => {
    expect(sameText(ours, "Spectravo test X3 &amp; &lt;ok&gt; https://t.co/AbC123xyz")).toBe(true);
    expect(sameText(ours, "Spectravo test X3 &amp; &lt;ok&gt; https://example.com/b0")).toBe(true); // a full address instead of t.co
    expect(sameText(ours, "Spectravo test X3 & <ok> https://t.co/AbC123xyz")).toBe(true); // no escaping at all
    expect(sameText(ours, "Spectravo test X3 &amp; &lt;OK&gt; https://t.co/AbC123xyz")).toBe(false);
    expect(sameText(ours, "Spectravo test X3 &amp; &lt;ok&gt;")).toBe(false); // the link is missing
    expect(maskOurs("a https://x.y/z b")).toBe(maskTimeline("a https://t.co/q b"));
  });
});

describe("small helpers", () => {
  it("parseUsd accepts plain amounts of at most one dollar and nothing else", () => {
    expect(parseUsd("0.015")).toBe(0.015);
    expect(parseUsd("$0.2")).toBe(0.2);
    expect(parseUsd(" 0 ")).toBe(0);
    for (const bad of ["", "abc", "1.5", "-0.1", "0.015 usd", "1e-2", "0,015", "$$1"]) expect(parseUsd(bad), bad).toBeNull();
  });
  it("shapeOf keeps names and types and drops every value", () => {
    const s = JSON.stringify(shapeOf({ data: { id: "1860000000000000001", text: "secret words", n: 3, ok: true, nothing: null }, meta: { result_count: 2 }, list: [{ a: "x" }] }));
    expect(s).toBe(JSON.stringify({ data: { id: "digits(19)", text: "string", n: "number", ok: "boolean", nothing: "null" }, meta: { result_count: "number" }, list: [{ a: "string" }] }));
    expect(s).not.toContain("secret words");
  });
});
