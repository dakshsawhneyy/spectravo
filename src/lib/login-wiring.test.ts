import { readFileSync, readdirSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";

// S-136: the sign-in form must go through the rate limit. These read the source of the Server Action, because the action itself
// needs a running Next server (the behaviour of signIn is tested against a real database in login-limit.int.test.ts).
const actions = readFileSync("src/app/actions.ts", "utf8");
const loginAction = actions.slice(actions.indexOf("export async function loginAction"), actions.indexOf("export async function logoutAction"));

describe("S-136 loginAction is wired to the limiter", () => {
  it("signs in through signIn (never straight through checkLogin, which has no limit)", () => {
    expect(loginAction).toContain("signIn(");
    expect(loginAction).not.toContain("checkLogin(");
  });
  it("counts against the address from clientAddress(headers), never a value typed in the form", () => {
    expect(loginAction).toContain("clientAddress(await headers())");
    expect(loginAction).not.toMatch(/form\.get\(["']address|text\(form, ["']address/);
  });
  it("answers a lockout and a wrong password with fixed codes only, and no email in the redirect", () => {
    expect(loginAction).toContain("/?e=locked&w=");
    expect(loginAction).toContain('redirect("/?e=bad_login")');
    expect(loginAction).not.toMatch(/redirect\(`[^`]*\$\{[^}]*email/i);
  });
  it("nothing else in the app calls checkLogin (a second door around the limit)", () => {
    const stack = ["src/app/page.tsx", "src/app/compose-actions.ts", "src/app/actions.ts"].map((f) => readFileSync(f, "utf8")).join("\n");
    expect(stack).not.toMatch(/checkLogin\(/);
  });
});

describe("S-136 every way into a session goes through startSession / endSession (rotation and server-side logout)", () => {
  const setup = actions.slice(actions.indexOf("export async function setupAction"), actions.indexOf("export async function loginAction"));
  const logout = actions.slice(actions.indexOf("export async function logoutAction"), actions.indexOf("// ---- connect Bluesky"));
  it("sign-in and first-account setup both call startSession; logout calls endSession", () => {
    expect(loginAction).toContain("startSession(");
    expect(setup).toContain("startSession(");
    expect(logout).toContain("endSession()");
  });
  it("only src/lib/auth.ts writes to the sessions table or sets the session cookie", () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(`${d}/${n}`).isDirectory() ? walk(`${d}/${n}`) : [`${d}/${n}`]));
    const offenders = walk("src")
      .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f) && f !== "src/lib/auth.ts" && f !== "src/db/schema.ts")
      .filter((f) => /insert into sessions|delete from sessions|SESSION_COOKIE,\s*\w+,\s*\{|\.set\(\s*["']spectravo_session/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
