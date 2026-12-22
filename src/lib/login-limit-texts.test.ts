import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { KNOWN_DAYS } from "@/lib/known-browser";
import { LOGIN_LIMITS } from "@/lib/login-limit";

// S-139 (S-137 F1): the three texts that describe the lockout (docs/security.md, the note on /security, the header comment of
// src/lib/login-limit.ts) used to say the owner "keeps 5 tries of their own". Without a proxy nobody does. These tests pin what the texts must say
// (with a proxy / without a proxy / the known browser), tie their numbers to the constants, and fail if the old false sentences come back.
const docs = readFileSync("docs/security.md", "utf8");
const page = readFileSync("src/app/security/page.tsx", "utf8");
const limitSrc = readFileSync("src/lib/login-limit.ts", "utf8");
const header = limitSrc.slice(0, limitSrc.indexOf("import { createHash }"));
const section = (text: string, from: string, to: string) => {
  const start = text.indexOf(from);
  expect(start, `"${from}" is in the text`).toBeGreaterThan(-1);
  const end = text.indexOf(to, start + from.length);
  expect(end, `"${to}" follows "${from}"`).toBeGreaterThan(start);
  return text.slice(start, end);
};
const rateDocs = section(docs, "## Login rate limiting", "## Forgot the password");

describe("S-139 the numbers in the texts are the numbers in the code", () => {
  it("docs/security.md table: one row per bucket, each cap equal to LOGIN_LIMITS", () => {
    const rows = Object.fromEntries([...rateDocs.matchAll(/^\| (pair|account|ip|known) \|[^|]*\| \*\*(\d+)\*\* \|$/gm)].map((m) => [m[1], Number(m[2])]));
    expect(rows).toEqual({ pair: LOGIN_LIMITS.pair, account: LOGIN_LIMITS.account, ip: LOGIN_LIMITS.ip, known: LOGIN_LIMITS.known });
  });

  it("docs/security.md says 15 minutes and the known cookie's lifetime from the constants", () => {
    expect(rateDocs).toContain(`window: the last **${LOGIN_LIMITS.windowMinutes} minutes**`);
    expect(rateDocs).toContain(`valid **${KNOWN_DAYS} days**`);
    expect(rateDocs).toContain(`(${LOGIN_LIMITS.known} per ${LOGIN_LIMITS.windowMinutes} minutes, keyed by that cookie)`);
  });

  it("the /security note takes its numbers from LOGIN_LIMITS (no hard-coded 5 or 15 that can drift)", () => {
    const note = section(page, "Wrong passwords are limited", "</p>");
    for (const k of ["known", "pair", "windowMinutes"]) expect(note, k).toContain(`LOGIN_LIMITS.${k}`);
    expect(note).not.toMatch(/(?<![\w.])(5|10|15|20|30)(?![\w])\s*(tries|minutes|wrong)/);
  });

  it("the header comment of login-limit.ts quotes the caps that LOGIN_LIMITS holds", () => {
    expect(header).toMatch(new RegExp(`pair\\s+this email typed from this address\\s+cap\\s+${LOGIN_LIMITS.pair}\\b`));
    expect(header).toMatch(new RegExp(`account\\s+this email typed from anywhere\\s+cap\\s+${LOGIN_LIMITS.account}\\b`));
    expect(header).toMatch(new RegExp(`ip\\s+this address, whatever email it types\\s+cap\\s+${LOGIN_LIMITS.ip}\\b`));
    expect(header).toContain(`(known, cap ${LOGIN_LIMITS.known} per ${LOGIN_LIMITS.windowMinutes}`);
  });
});

describe("S-139 the texts say what happens WITHOUT a proxy, and WITH one", () => {
  it("docs: a with-proxy bullet and a without-proxy bullet, the second one saying the owner does NOT keep tries of his own and that 5 wrong guesses lock a new browser out", () => {
    const withProxy = section(rateDocs, "**With a reverse proxy you control**", "**Without a proxy (the default)**");
    const without = section(rateDocs, "**Without a proxy (the default)**", "**The known browser** is the answer");
    expect(withProxy).toContain(`keep your own ${LOGIN_LIMITS.pair} tries`);
    expect(without).toContain("same address, `unknown`");
    expect(without).toContain(`${LOGIN_LIMITS.pair} wrong guesses at your email`);
    expect(without).toContain("browser without the known-browser cookie");
    expect(without).toContain("right password");
    expect(without).toContain(`**You do not keep ${LOGIN_LIMITS.pair} tries of your own without a proxy.**`);
    expect(without).toContain(`${LOGIN_LIMITS.ip} wrong guesses at *any*`);
    // the claim that the owner keeps his own tries must not appear in the without-proxy bullet
    expect(without).not.toMatch(/keep your own \d+ tries/);
  });

  it("docs: the honest limit names a browser that never signed in, with or without a proxy", () => {
    expect(rateDocs).toMatch(/\*\*The honest limit, with or without a proxy:\*\*[^]*never signed in[^]*can be kept out by a stranger/);
  });

  it("docs: the known-browser section states its rules (hash only, HttpOnly, SameSite=Lax, Secure like the session, not a login, ends on sign out everywhere / password change / log out keeps it)", () => {
    const k = section(rateDocs, "### The known-browser cookie", "### The address");
    for (const must of ["`spectravo_known`", "`HttpOnly`", "`SameSite=Lax`", "`Secure` by the same rule as the session cookie", "only its SHA-256", "**It is not a login.**", "**Sign out everywhere**", "password hash changes", "**Log out keeps it**", "2FA code"]) {
      expect(k, must).toContain(must);
    }
  });

  it("docs: the recovery list starts with 'use a browser you signed in with before'", () => {
    expect(section(docs, "### Recovery from a lockout", "## Forgot the password")).toMatch(/1\. \*\*Use a browser you signed in with before\*\*/);
  });

  it("the /security note says the same: known browsers have their own tries; the others share them; without a proxy 'anybody'", () => {
    const note = section(page, "Wrong passwords are limited", "</p>");
    expect(note).toContain("A browser you have signed in with before has");
    expect(note).toContain("a stranger cannot use up");
    expect(note).toContain("without a reverse proxy");
    expect(note).toContain("from anybody");
    expect(note).toContain("keep a");
    expect(note).toContain("a browser you used before still gets in");
  });

  it("the header comment of login-limit.ts: the owner 'keeps his own tries' only in the WITH-proxy paragraph; the WITHOUT-proxy paragraph says he does NOT", () => {
    const iWith = header.indexOf("WITH a proxy");
    const iKeeps = header.indexOf("keeps his own 5 tries");
    const iWithout = header.indexOf("WITHOUT a proxy");
    const iNot = header.indexOf("does NOT keep 5 tries of his own");
    expect(iWith).toBeGreaterThan(-1);
    expect(iWithout).toBeGreaterThan(iWith);
    expect(iKeeps).toBeGreaterThan(iWith);
    expect(iKeeps).toBeLessThan(iWithout);
    expect(iNot).toBeGreaterThan(iWithout);
    // the paragraph that says "WITHOUT a proxy" also says what the owner's own browser can do about it
    expect(header.slice(iWithout)).toContain("The way out for the owner's own browser is the known-browser cookie (src/lib/known-browser.ts)");
    expect(header.slice(iWithout)).toContain("A browser that never signed in");
    expect(header.slice(iWithout)).toContain("CAN be kept out by a stranger");
  });
});

describe("S-139 the old, wrong sentences do not come back", () => {
  it("docs/security.md", () => {
    expect(docs).not.toMatch(/fills the \*account\* bucket \(20\) but not your own \*pair\* bucket/);
    expect(docs).not.toMatch(/5 tries from your usual address\)\.\s*\*\*The honest limit/);
  });
  it("the /security note", () => {
    expect(page).not.toContain("5 tries from one address, then a wait");
    expect(page).not.toMatch(/\(5 tries from one address/);
  });
  it("the header comment of login-limit.ts", () => {
    expect(header).not.toContain("Why three buckets, not two");
    expect(header).not.toContain("the owner, from their usual address, still has 5 tries of their own as long as the account bucket has room");
  });
});

describe("S-137 F5 / F6: the proxy notes in docs/security.md", () => {
  const addr = section(docs, "### The address, and `TRUSTED_PROXY_HOPS`", "### Recovery from a lockout");

  it("F5: says a wrong TRUSTED_PROXY_HOPS voids the ip bucket, what still holds, and that the warning exists (with its real wording)", () => {
    expect(addr).toContain("silently voids the ip bucket");
    expect(addr).toContain("reachable **only** through your proxy");
    expect(addr).toContain(`**account bucket (${LOGIN_LIMITS.account} per email)**`);
    const warning = /login-limit: TRUSTED_PROXY_HOPS is N but a visitor arrived with fewer X-Forwarded-For entries than that/.exec(addr)?.[0];
    expect(warning).toBeDefined();
    // the quoted warning is the start of the sentence the code really logs
    expect(limitSrc).toContain(warning!.replace("TRUSTED_PROXY_HOPS is N", "TRUSTED_PROXY_HOPS is ${hops}"));
  });

  it("S-141 R1: the docs say a missing header is filled in by Next (no warning with hops=1, warning only with 2 or more)", () => {
    expect(addr).toContain("fills in a missing\n`X-Forwarded-For` with the address of the connection");
    expect(addr).toContain("With `TRUSTED_PROXY_HOPS=1` **there is no warning, ever.**");
    expect(addr).toContain("every visitor is counted under the\n  proxy's own address");
    expect(addr).toContain("With `TRUSTED_PROXY_HOPS=2` or more");
    // the old, false claim: that a proxy without the header is what the warning reports
    expect(addr).not.toMatch(/or the proxy does not add `X-Forwarded-For`\)/);
    expect(limitSrc).toContain("The warning therefore exists only for TRUSTED_PROXY_HOPS of 2 or more");
  });

  it("S-141 R1: the claim rests on Next's own server filling the header in, so that line is pinned: if a Next upgrade changes it this fails and the three texts get re-read", () => {
    const base = readFileSync("node_modules/next/dist/server/base-server.js", "utf8");
    expect(base).toMatch(/req\.headers\['x-forwarded-for'\] \?\?= [^\n]*remoteAddress/);
  });

  it("F6: says X-Forwarded-Proto is trusted whether or not TRUSTED_PROXY_HOPS is set, names the three things it decides, and says why it is harmless", () => {
    expect(addr).toContain("`X-Forwarded-Proto` is trusted by a different rule");
    expect(addr).toContain("**whether or not** `TRUSTED_PROXY_HOPS` is set");
    for (const x of ["`Secure` flag", "`Strict-Transport-Security`", "the CSRF check expects"]) expect(addr, x).toContain(x);
    expect(addr).toContain("harmless");
  });

  it("F6, the rule itself: X-Forwarded-Proto is read with no proxy declared (so the note is true), and X-Forwarded-For is not", async () => {
    const { isHttpsRequest } = await import("@/lib/security-headers");
    const { clientAddress } = await import("@/lib/login-limit");
    const h = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });
    const both = h({ "x-forwarded-proto": "https", "x-forwarded-for": "198.51.100.7" });
    expect(isHttpsRequest(both, undefined)).toBe(true); // no TRUSTED_PROXY_HOPS involved at all
    expect(clientAddress(both, 0)).toBe("unknown"); // X-Forwarded-For is ignored without a declared proxy
  });
});
