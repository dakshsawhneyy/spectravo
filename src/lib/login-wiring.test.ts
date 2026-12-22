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
  it("only src/lib/auth.ts writes to the sessions table or sets the session cookie (src/lib/two-factor.ts may only DELETE sessions: it ends the other ones when 2FA goes on or off)", () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(`${d}/${n}`).isDirectory() ? walk(`${d}/${n}`) : [`${d}/${n}`]));
    const src = walk("src").filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f) && f !== "src/db/schema.ts");
    const offenders = src
      .filter((f) => f !== "src/lib/auth.ts")
      .filter((f) => /insert into sessions|update sessions|SESSION_COOKIE,\s*\w+,\s*\{|\.set\(\s*["']spectravo_session/.test(readFileSync(f, "utf8")) || (f !== "src/lib/two-factor.ts" && /delete from sessions/.test(readFileSync(f, "utf8"))));
    expect(offenders).toEqual([]);
  });
});

describe("S-136 step 7: two-factor wiring", () => {
  const sec = readFileSync("src/app/security-actions.ts", "utf8");
  const part = (name: string) => sec.slice(sec.indexOf(`export async function ${name}`));
  it("the login action hands the typed code to signIn and answers need_code / bad_code with fixed codes", () => {
    expect(loginAction).toContain('text(form, "code")');
    expect(loginAction).toContain("/?e=need_code");
    expect(loginAction).toContain("/?e=bad_code");
  });
  it("the sign-in form has a code box that is NOT required (2FA is off by default)", () => {
    const page = readFileSync("src/app/page.tsx", "utf8");
    const box = /<input name="code"[^>]*>/.exec(page)?.[0] ?? "";
    expect(box).not.toBe("");
    expect(box).not.toContain("required");
  });
  it("switching 2FA on asks for the password again; switching it off asks for the password AND a code, in one counted attempt", () => {
    expect(part("confirmTwoFactorAction").split("export async function")[1]).toContain("confirmPassword(");
    const off = part("disableTwoFactorAction");
    expect(off).toMatch(/confirmPassword\([^\n]*text\(form, "code"\)[^\n]*\)/);
  });
  it("every 2FA action checks the session first", () => {
    for (const n of ["startTwoFactorAction", "cancelTwoFactorSetupAction", "confirmTwoFactorAction", "disableTwoFactorAction"]) {
      const body = part(n).split(/\nexport async function /)[0];
      expect(body, n).toContain("getCurrentUser()");
    }
  });
  it("the secret is encrypted with a context naming the user and the column, and never read back after setup", () => {
    const tf = readFileSync("src/lib/two-factor.ts", "utf8");
    expect(tf).toContain("`user:${userId}:totp_secret`");
    expect(tf).toMatch(/encrypt\(secret, ctxTotp\(who\.userId\)\)/);
    expect(tf).toMatch(/decrypt\(row\.totp_secret_enc!, row\.totp_key_version!, ctxTotp\(userId\)\)/);
  });
  it("the security page needs a session", () => {
    expect(readFileSync("src/app/security/page.tsx", "utf8")).toMatch(/getCurrentUser\(\);\s*if \(!user\) redirect\("\/"\)/);
  });
});
