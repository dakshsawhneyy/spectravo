import { describe, expect, it } from "vitest";
import { EXPIRY_CHOICES_DAYS, DEFAULT_EXPIRY_DAYS, TOKEN_LENGTH, TOKEN_PREFIX, hashToken, looksLikeToken, newToken, normalizeTokenName, parseBearer } from "@/lib/mcp/tokens";

// S-270 A2, the parts that need no database: what a token looks like, how it is hashed, what a name may be, how a header is read.
// Fixtures are joined at run time (the repo's gitleaks rule spectravo-mcp-token would flag a literal token-shaped string).
const fake = (fill: string) => ["spv", "_", fill.repeat(43).slice(0, 43)].join("");

describe("S-270 A2 token format", () => {
  it("is spv_ + 43 base64url characters (32 random bytes), 47 characters in all", () => {
    const t = newToken();
    expect(t.token.startsWith(TOKEN_PREFIX)).toBe(true);
    expect(t.token).toHaveLength(TOKEN_LENGTH);
    expect(TOKEN_LENGTH).toBe(47);
    expect(t.token).toMatch(/^spv_[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(t.token.slice(4), "base64url")).toHaveLength(32);
  });

  it("the stored form is the lowercase hex SHA-256 of the whole token, and the prefix is its first 8 characters", () => {
    const t = newToken();
    expect(t.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(t.hash).toBe(hashToken(t.token));
    expect(t.prefix).toBe(t.token.slice(0, 8));
    // the hash and the prefix together do not contain the rest of the token
    expect(t.hash.includes(t.token.slice(8))).toBe(false);
  });

  it("two tokens differ, and so do their hashes (a few hundred draws, no repeat)", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 300; i++) seen.add(newToken().token);
    expect(seen.size).toBe(300);
  });

  it("looksLikeToken accepts the shape and refuses every near miss (wrong prefix, 46 or 48 characters, a character outside base64url, a space)", () => {
    expect(looksLikeToken(newToken().token)).toBe(true);
    expect(looksLikeToken(fake("-"))).toBe(true); // a token may start and end with - or _
    expect(looksLikeToken(fake("_"))).toBe(true);
    expect(looksLikeToken(fake("a").slice(0, 46))).toBe(false);
    expect(looksLikeToken(fake("a") + "a")).toBe(false);
    expect(looksLikeToken(fake("a").replace("spv_", "spw_"))).toBe(false);
    expect(looksLikeToken(fake("a").slice(0, 46) + "+")).toBe(false);
    expect(looksLikeToken(fake("a").slice(0, 46) + "=")).toBe(false);
    expect(looksLikeToken(fake("a") + " ")).toBe(false);
    expect(looksLikeToken(" " + fake("a"))).toBe(false);
    expect(looksLikeToken(fake("a") + "\n")).toBe(false);
    expect(looksLikeToken("")).toBe(false);
  });
});

describe("S-270 A2 the Authorization header", () => {
  const good = fake("a");
  it("reads `Bearer <token>`, with the scheme in any case", () => {
    expect(parseBearer(`Bearer ${good}`)).toBe(good);
    expect(parseBearer(`bearer ${good}`)).toBe(good);
    expect(parseBearer(`BEARER ${good}`)).toBe(good);
  });
  it("refuses everything else: no header, another scheme, no space, two spaces, an empty token, a token with a suffix, two values, a Basic header", () => {
    for (const h of [null, "", "Bearer", "Bearer ", `Bearer  ${good}`, `Bearer${good}`, `Token ${good}`, `Basic ${good}`, `Bearer ${good}x`, `Bearer ${good}, Bearer ${good}`, `Bearer ${good} extra`, good, `Bearer ${good.slice(0, 20)}`]) {
      expect(parseBearer(h), String(h)).toBeNull();
    }
  });
});

describe("S-270 A2 token name and expiry", () => {
  it("a name is trimmed, 1 to 80 characters, and has no control, line-break or direction-changing characters", () => {
    expect(normalizeTokenName("  Claude Code on laptop  ")).toBe("Claude Code on laptop");
    expect(normalizeTokenName("x".repeat(80))).toHaveLength(80);
    expect(normalizeTokenName("x".repeat(81))).toBeNull();
    expect(normalizeTokenName("")).toBeNull();
    expect(normalizeTokenName("   ")).toBeNull();
    for (const bad of ["a\nb", "a\tb", "a\u0000b", "a\u202eb", "a\u2066b", "a\u200fb"]) expect(normalizeTokenName(bad), JSON.stringify(bad)).toBeNull();
    expect(normalizeTokenName("日本語のトークン 😀")).toBe("日本語のトークン 😀");
    expect(normalizeTokenName(undefined as unknown as string)).toBeNull();
  });
  it("the expiry choices are 30, 90 and 365 days, 90 is the default, and there is no never", () => {
    expect([...EXPIRY_CHOICES_DAYS]).toEqual([30, 90, 365]);
    expect(DEFAULT_EXPIRY_DAYS).toBe(90);
  });
});
