import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Pool } from "pg";
import { totp } from "@/lib/totp";

// S-270 A2 (design 2.2, tests 16 and T6) against a REAL Postgres: the three AI-token Server Actions, called the way the browser calls them
// (next/headers is a small fake browser with a cookie jar; next/navigation's redirect throws like Next's does).
const url = process.env.TEST_DATABASE_URL;

const browser = vi.hoisted(() => ({ jar: new Map<string, string>(), requestHeaders: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (browser.jar.has(name) ? { name, value: browser.jar.get(name)! } : undefined),
    set: (name: string, value: string) => void browser.jar.set(name, value),
    delete: (name: string) => void browser.jar.delete(name),
  }),
  headers: async () => ({ get: (n: string) => browser.requestHeaders[n.toLowerCase()] ?? null }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  },
}));

describe.skipIf(!url)("S-270 the AI-token actions (real Postgres)", () => {
  let pool: Pool;
  let auth: typeof import("@/lib/auth");
  let tf: typeof import("@/lib/two-factor");
  let act: typeof import("@/app/mcp-actions");
  let t: typeof import("@/lib/mcp/tokens");
  let M: typeof import("@/lib/mcp/token-messages");
  let workspaceId: string;
  let userId: string;
  const email = `mcp-${randomUUID()}@example.test`;
  const password = `pw-${randomBytes(9).toString("hex")}`;
  const now = () => Date.now() / 1000;
  const form = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    return f;
  };
  const good = (extra: Record<string, string> = {}) => form({ name: "Claude Code on laptop", scope: "read_draft", days: "90", password, ...extra });
  const liveCount = async () => (await t.listTokens(workspaceId, userId)).filter((x) => x.state === "live").length;
  const attempts = async () => (await pool.query("select count(*)::int as n from login_attempts")).rows[0].n as number;
  async function signedIn() {
    browser.jar.clear();
    await auth.startSession(userId, workspaceId);
  }
  async function reset() {
    browser.jar.clear();
    browser.requestHeaders = {};
    await pool.query("delete from login_attempts");
    await pool.query("delete from sessions where workspace_id = $1", [workspaceId]);
    await pool.query("delete from known_browsers where workspace_id = $1", [workspaceId]);
    await pool.query("update api_tokens set revoked_at = now(), revoked_reason = 'owner' where workspace_id = $1 and revoked_at is null", [workspaceId]);
    await tf.cancelSetup({ userId, workspaceId });
    if ((await tf.twoFactorState(userId, workspaceId)) === "on") await tf.turnOff({ userId, workspaceId }, null);
  }
  async function turnOn2fa(): Promise<string> {
    const sec = await import("@/app/security-actions");
    await signedIn();
    const started = await sec.startTwoFactorAction();
    const done = await sec.confirmTwoFactorAction({ state: "pending" }, form({ password, code: totp(started.secret!, now()) }));
    if (!done.recoveryCodes) throw new Error("2FA did not go on");
    return started.secret!;
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    pool = (await import("@/lib/db")).getPool();
    auth = await import("@/lib/auth");
    tf = await import("@/lib/two-factor");
    act = await import("@/app/mcp-actions");
    t = await import("@/lib/mcp/tokens");
    M = await import("@/lib/mcp/token-messages");
    workspaceId = (await pool.query("insert into workspaces (name) values ('s270 actions') returning id")).rows[0].id;
    userId = (await pool.query("insert into users (workspace_id, email, password_hash) values ($1, $2, $3) returning id", [workspaceId, email, await auth.hashPassword(password)])).rows[0].id;
  }, 60_000);
  beforeEach(reset);
  afterAll(async () => {
    await pool.query("delete from login_attempts");
    await pool.query("delete from workspaces where id = $1", [workspaceId]);
  });

  it("signed in + the right password (2FA off): a token is made and its plain value comes back ONCE, in the result; the database holds only the hash", async () => {
    await signedIn();
    const r = await act.createMcpTokenAction({ ok: false }, good());
    expect(r.ok).toBe(true);
    expect(r.token).toMatch(/^spv_[A-Za-z0-9_-]{43}$/);
    expect(r.message).toBe(M.MCP_TOKEN_MESSAGES.created);
    expect(r.message).not.toContain(r.token!);
    expect(r.created).toMatchObject({ name: "Claude Code on laptop", scope: "read_draft", prefix: r.token!.slice(0, 8) });
    expect(new Date(r.created!.expiresAt).getTime() - Date.now()).toBeGreaterThan(89 * 86400_000);
    expect(await t.verifyToken(r.token!)).toMatchObject({ workspaceId, userId, scope: "read_draft" });
    const dump = (await pool.query("select t::text as s from api_tokens t where workspace_id = $1", [workspaceId])).rows.map((x) => x.s).join("\n");
    expect(dump).not.toContain(r.token!);
    // a second look at the list shows the prefix, never the token
    expect(JSON.stringify(await t.listTokens(workspaceId, userId))).not.toContain(r.token!);
  });

  it("no session: nothing is made and the answer says so (and no password attempt is counted)", async () => {
    const r = await act.createMcpTokenAction({ ok: false }, good());
    expect(r).toEqual({ ok: false, message: M.MCP_TOKEN_MESSAGES.signed_out });
    expect(await liveCount()).toBe(0);
    expect(await attempts()).toBe(0);
  });

  it("a wrong password is refused, nothing is made, and the attempt is counted in the login buckets (a hijacked session cannot guess it for free)", async () => {
    await signedIn();
    const r = await act.createMcpTokenAction({ ok: false }, good({ password: "not-the-password" }));
    expect(r).toEqual({ ok: false, message: M.MCP_TOKEN_MESSAGES.wrong_password });
    expect(await liveCount()).toBe(0);
    expect(await attempts()).toBeGreaterThan(0);
    expect(JSON.stringify(r)).not.toContain("not-the-password");
  });

  it("too many wrong passwords lock the action out, and then even the RIGHT password makes nothing", async () => {
    await signedIn();
    let locked = false;
    for (let i = 0; i < 40 && !locked; i++) locked = (await act.createMcpTokenAction({ ok: false }, good({ password: `wrong-${i}` }))).message === M.MCP_TOKEN_MESSAGES.locked;
    expect(locked).toBe(true);
    expect((await act.createMcpTokenAction({ ok: false }, good())).message).toBe(M.MCP_TOKEN_MESSAGES.locked);
    expect(await liveCount()).toBe(0);
  }, 120_000);

  it("2FA ON: no code, a wrong code and the right password with a stale code are refused (and counted); the right password + the current code makes the token", async () => {
    const secret = await turnOn2fa();
    await signedIn();
    const before = await attempts();
    expect((await act.createMcpTokenAction({ ok: false }, good())).message).toBe(M.MCP_TOKEN_MESSAGES.bad_code);
    expect((await act.createMcpTokenAction({ ok: false }, good({ code: "000000" === totp(secret, now()) ? "111111" : "000000" }))).message).toBe(M.MCP_TOKEN_MESSAGES.bad_code);
    expect(await liveCount()).toBe(0);
    expect(await attempts()).toBeGreaterThan(before);
    const ok = await act.createMcpTokenAction({ ok: false }, good({ code: totp(secret, now() + 30) }));
    expect(ok.ok).toBe(true);
    expect(await liveCount()).toBe(1);
  }, 60_000);

  it("2FA OFF: a code in the form is ignored (the password alone is enough, as at sign-in)", async () => {
    await signedIn();
    expect((await act.createMcpTokenAction({ ok: false }, good({ code: "123456" }))).ok).toBe(true);
  });

  it("a bad name, scope or number of days is refused with its own sentence BEFORE any password attempt is spent (sent here with a WRONG password: it must not be counted); nothing is made", async () => {
    await signedIn();
    const cases: [Record<string, string>, keyof typeof M.MCP_TOKEN_MESSAGES][] = [
      [{ name: "" }, "bad_name"],
      [{ name: "a\nb" }, "bad_name"],
      [{ name: "x".repeat(81) }, "bad_name"],
      [{ scope: "schedule" }, "bad_scope"],
      [{ scope: "" }, "bad_scope"],
      [{ days: "7" }, "bad_expiry"],
      [{ days: "never" }, "bad_expiry"],
      [{ days: "" }, "bad_expiry"],
    ];
    for (const [over, word] of cases) expect((await act.createMcpTokenAction({ ok: false }, good({ password: "not-the-password", ...over }))).message, JSON.stringify(over)).toBe(M.MCP_TOKEN_MESSAGES[word]);
    expect(await liveCount()).toBe(0);
    expect(await attempts()).toBe(0);
  });

  it("the sixth live token is refused with its sentence; revoking one makes room", async () => {
    await signedIn();
    for (let i = 0; i < 5; i++) expect((await act.createMcpTokenAction({ ok: false }, good({ name: `t${i}` }))).ok).toBe(true);
    expect(await act.createMcpTokenAction({ ok: false }, good({ name: "sixth" }))).toEqual({ ok: false, message: M.MCP_TOKEN_MESSAGES.too_many });
    const first = (await t.listTokens(workspaceId, userId))[0];
    await act.revokeMcpTokenAction(form({ id: first.id }));
    expect((await act.createMcpTokenAction({ ok: false }, good({ name: "sixth again" }))).ok).toBe(true);
  }, 60_000);

  it("revoking needs only the session (no password in the form): one token, then all; a token that is not yours or not there changes nothing", async () => {
    await signedIn();
    const a = await act.createMcpTokenAction({ ok: false }, good({ name: "a" }));
    const b = await act.createMcpTokenAction({ ok: false }, good({ name: "b" }));
    await act.revokeMcpTokenAction(form({ id: a.created!.id }));
    expect(await t.verifyToken(a.token!)).toBeNull();
    expect(await t.verifyToken(b.token!)).not.toBeNull();
    await act.revokeMcpTokenAction(form({ id: randomUUID() }));
    await act.revokeMcpTokenAction(form({ id: "not-a-uuid" })); // a malformed id changes nothing and does not throw
    expect(await t.verifyToken(b.token!)).not.toBeNull();
    await act.revokeAllMcpTokensAction();
    expect(await t.verifyToken(b.token!)).toBeNull();
    expect((await t.listTokens(workspaceId, userId)).every((x) => x.state === "revoked" && x.revokedReason === "owner")).toBe(true);
  });

  it("without a session the revoke actions redirect to / and revoke nothing", async () => {
    await signedIn();
    const a = await act.createMcpTokenAction({ ok: false }, good());
    browser.jar.clear();
    await expect(act.revokeMcpTokenAction(form({ id: a.created!.id }))).rejects.toThrow("NEXT_REDIRECT /");
    await expect(act.revokeAllMcpTokensAction()).rejects.toThrow("NEXT_REDIRECT /");
    expect(await t.verifyToken(a.token!)).not.toBeNull();
  });

  it("every action takes only a FormData (or nothing): `next dev` prints Server Action arguments, so no argument may ever be a password, a code or a token", () => {
    const src = readFileSync("src/app/mcp-actions.ts", "utf8");
    const sigs = [...src.matchAll(/export async function (\w+)\(([^)]*)\)/g)].map((m) => [m[1], m[2].replace(/\s+/g, " ").trim()]);
    expect(sigs).toEqual([
      ["createMcpTokenAction", "_prev: McpTokenState, form: FormData"],
      ["revokeMcpTokenAction", "form: FormData"],
      ["revokeAllMcpTokensAction", ""],
    ]);
  });
});
