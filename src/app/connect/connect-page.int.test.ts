import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { randomBytes, randomUUID } from "node:crypto";
import { LINKEDIN_STEPS } from "@/wizard/linkedin.steps";

// M5a A4, tests 23, 24, 28, 43, 65 at the PAGE: /connect/linkedin is rendered for real (the page function, a real session, real Postgres) and its HTML is read.
//   * `next/headers` is a cookie jar + header bag, `next/navigation`'s redirect throws a marker (as in connect-wiring.int.test.ts);
//   * the page frame (SvShell: menu, theme button, footer) is replaced by a plain wrapper: it is not what is tested here, and it holds
//     client hooks a node test cannot run. Everything else is the real page, the real wizard components, the real guards.
// Needs TEST_DATABASE_URL (already migrated). Skipped without it.
const url = process.env.TEST_DATABASE_URL;

const jar = vi.hoisted(() => ({ cookies: new Map<string, string>(), headers: new Headers() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.cookies.has(name) ? { name, value: jar.cookies.get(name) } : undefined),
    set: (name: string, value: string) => void jar.cookies.set(name, value),
    delete: (name: string) => void jar.cookies.delete(name),
  }),
  headers: async () => jar.headers,
}));
class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({
  redirect: (to: string): never => {
    throw new Redirected(to);
  },
  notFound: (): never => {
    throw new Error("not found");
  },
  useRouter: () => ({ refresh() {} }),
}));
vi.mock("@/components/sv/sv-shell", () => ({
  SvShell: ({ children }: { children: ReactNode }) => createElement("div", { "data-testid": "shell" }, children),
  whoIs: (email: string) => ({ name: email, initials: "T" }),
}));

const BASE = "http://127.0.0.1:3535";
const CB = `${BASE}/api/oauth/linkedin/callback`;
// a secret-shaped value is joined at run time: a literal of this shape in a file is flagged by the repo's secret scan
const SECRET = ["Sec", "-9fK2xQ7v", "LmZ4wR8t"].join("");

describe.skipIf(!url)("the LinkedIn connect page (tests 23, 24, 28, 43, 65)", () => {
  let pool: import("pg").Pool;
  let auth: typeof import("@/lib/auth");
  let apps: typeof import("@/lib/platform-apps");
  let connections: typeof import("@/lib/connections");
  let actions: typeof import("./actions");
  let Page: typeof import("./[platform]/page").default;
  const saved: Record<string, string | undefined> = {};
  const made: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    for (const k of ["APP_BASE_URL", "M5_ALLOW_NON_LOOPBACK"]) saved[k] = process.env[k];
    pool = (await import("@/lib/db")).getPool();
    auth = await import("@/lib/auth");
    apps = await import("@/lib/platform-apps");
    connections = await import("@/lib/connections");
    actions = await import("./actions");
    Page = (await import("./[platform]/page")).default;
  }, 60_000);

  afterAll(async () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    for (const ws of made) await pool.query("delete from workspaces where id = $1", [ws]);
  });

  beforeEach(() => {
    process.env.APP_BASE_URL = BASE;
    delete process.env.M5_ALLOW_NON_LOOPBACK;
    jar.cookies.clear();
    jar.headers = new Headers({ host: "127.0.0.1:3535", origin: BASE });
  });

  async function person(timezone = "Asia/Kolkata") {
    const workspaceId = (await pool.query("insert into workspaces (name) values ('a4 page') returning id")).rows[0].id as string;
    made.push(workspaceId);
    const userId = (await pool.query("insert into users (workspace_id, email, timezone) values ($1, $2, $3) returning id", [workspaceId, `a4-${randomUUID()}@example.test`, timezone])).rows[0].id as string;
    jar.cookies.clear();
    await auth.startSession(userId, workspaceId);
    return { workspaceId, userId };
  }
  const render = async (platform = "linkedin", q: { e?: string; done?: string; why?: string } = {}) => renderToStaticMarkup((await Page({ params: Promise.resolve({ platform }), searchParams: Promise.resolve(q) })) as ReactNode as never);
  const saveKeys = (workspaceId: string, over: { clientId?: string; redirectUri?: string } = {}) =>
    apps.saveAppKeys({ workspaceId, platform: "linkedin", clientId: over.clientId ?? "86abcdEFGH1234", clientSecret: SECRET, redirectUri: over.redirectUri ?? CB });
  const connect = (workspaceId: string, userId: string, o: { label?: string; hardExpiresAt?: Date | null; scopes?: string | null; status?: string } = {}) =>
    connections
      .saveConnection({ workspaceId, userId, platform: "linkedin", credentials: { accessToken: "tok-aaaaaaaaaaaaaaaa", refreshToken: "", accountId: `m-${randomUUID()}`, accountLabel: o.label ?? "Asha Rao" }, hardExpiresAt: o.hardExpiresAt === undefined ? new Date(Date.now() + 41 * 86_400_000) : o.hardExpiresAt, scopes: o.scopes === undefined ? "openid,profile,w_member_social" : o.scopes, refreshTokenOptional: true })
      .then(async (id) => {
        if (o.status && o.status !== "active") await pool.query("update connections set status = $2, status_reason = 'token_expired' where id = $1", [id, o.status]);
        return id;
      });
  const disabled = (html: string, label: string) => new RegExp(`<button[^>]*disabled[^>]*>${label}</button>`).test(html);

  describe("28: with JavaScript off the page still has the steps and the callback address", () => {
    it("the server HTML holds the header, all 8 steps, the callback in a read-only box (select-all works without scripts) and a Copy button", async () => {
      await person();
      const html = await render();
      expect(html).toContain("Connect LinkedIn: 8 steps, about 30 minutes. You only do this once.");
      expect((html.match(/<details/g) ?? []).length).toBe(8);
      for (const s of LINKEDIN_STEPS) expect(html, `step ${s.n}`).toContain(`Step ${s.n}.`);
      expect(html).toMatch(new RegExp(`<input[^>]*readOnly=""[^>]*value="${CB.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}"|<input[^>]*value="${CB.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}"[^>]*readOnly=""`));
      expect(html).toContain(">Copy<");
      expect(html).toContain("Check what I pasted");
    });
    it("the Company Page is the first thing, and step 5 on the page says the scope list must include openid, profile and w_member_social (and never 'exactly three')", async () => {
      await person();
      const html = await render();
      expect(html.indexOf("Make a LinkedIn Company Page")).toBeGreaterThan(-1);
      expect(html.indexOf("Make a LinkedIn Company Page")).toBeLessThan(html.indexOf("Create the app"));
      expect(html).toContain("must include openid, profile and w_member_social");
      expect(html).not.toMatch(/exactly three|remove the product that added/i);
      const { linkedinProvider } = await import("@/providers/linkedin");
      expect(linkedinProvider.oauth!.scopes).toEqual(["openid", "profile", "w_member_social"]);
    });
    it("every screenshot slot is a grey box with its alt text (no image file exists), and not yet walked is said on every step", async () => {
      await person();
      const html = await render();
      expect(html).not.toContain("<img");
      expect((html.match(/\[screenshot not added yet:/g) ?? []).length).toBe(LINKEDIN_STEPS.filter((s) => s.image).length);
      expect((html.match(/From LinkedIn&#x27;s docs and reports, not yet walked/g) ?? []).length).toBe(8);
    });
    it("with no keys saved yet the Connect button is off and step 1 is the open one", async () => {
      await person();
      const html = await render();
      expect(disabled(html, "Connect LinkedIn")).toBe(true);
      expect(html).toContain("Not connected yet.");
      expect((html.match(/<details open/g) ?? []).length).toBe(1);
      expect(html.indexOf("<details open")).toBeLessThan(html.indexOf("Step 2."));
    });
  });

  describe("23: the page is opened at another address than the callback's", () => {
    it("localhost page, 127.0.0.1 callback: Connect is blocked, both addresses are named, and the link changes only the host", async () => {
      const { workspaceId } = await person();
      await saveKeys(workspaceId);
      jar.headers = new Headers({ host: "localhost:3535" });
      const html = await render();
      expect(html).toContain("Connect is blocked");
      expect(html).toContain("You opened Spectravo at one address, but the platform must call back to another.");
      expect(html).toContain("<code>http://localhost:3535</code>");
      expect(html).toContain("<code>http://127.0.0.1:3535</code>");
      expect(html).toContain('href="http://127.0.0.1:3535/connect/linkedin"');
      expect(html).toContain("then sign in once more");
      expect(disabled(html, "Connect LinkedIn")).toBe(true);
    });
    it("the same address on both: no block, and with keys saved Connect works", async () => {
      const { workspaceId } = await person();
      await saveKeys(workspaceId);
      const html = await render();
      expect(html).not.toContain("Connect is blocked");
      expect(disabled(html, "Connect LinkedIn")).toBe(false);
    });
    it("a proxy's Host header is never turned into a callback address: no address of that host is shown as the callback or put in a box", async () => {
      await person();
      jar.headers = new Headers({ host: "evil.example", "x-forwarded-host": "evil.example" });
      const html = await render();
      expect(html).not.toContain("evil.example/api/oauth");
      expect(html).not.toContain(`value="http://evil.example`);
      expect(html).not.toContain(`value="https://evil.example`);
      // the only place it appears is the sentence that says where the person opened the page (as text)
      expect(html).toContain("<code>http://evil.example</code>");
      expect(html).toContain("<code>http://127.0.0.1:3535</code>");
    });
  });

  describe("24: APP_BASE_URL changed after the keys were saved", () => {
    it("the warning names the wizard step, Connect stays off until 'I updated it', then it works again", async () => {
      const { workspaceId, userId } = await person();
      await saveKeys(workspaceId);
      process.env.APP_BASE_URL = "http://127.0.0.1:3636";
      jar.headers = new Headers({ host: "127.0.0.1:3636", origin: "http://127.0.0.1:3636" });
      let html = await render();
      expect(html).toContain("The address LinkedIn must call back to has changed since you saved your keys.");
      expect(html).toContain("The address goes in step 5 below.");
      expect(html).toContain("I updated it in LinkedIn");
      expect(disabled(html, "Connect LinkedIn")).toBe(true);
      // the person says they changed it in LinkedIn: only now does it unblock
      const f = new FormData();
      f.set("platform", "linkedin");
      await expect(actions.acknowledgeCallbackAction(f)).rejects.toMatchObject({ to: "/connect/linkedin?e=callback_acknowledged" });
      html = await render("linkedin", { e: "callback_acknowledged" });
      expect(html).not.toContain("I updated it in LinkedIn");
      expect(disabled(html, "Connect LinkedIn")).toBe(false);
      expect(userId).toBeTruthy();
    });
  });

  describe("D11 / 4c: APP_BASE_URL unset, and the older localhost default", () => {
    it("unset: the page asks to set it, shows no callback and no made-up default, and Connect is off", async () => {
      const { workspaceId } = await person();
      await saveKeys(workspaceId);
      delete process.env.APP_BASE_URL;
      const html = await render();
      expect(html).toContain("APP_BASE_URL is not set.");
      expect(html).toContain("The callback address cannot be worked out yet");
      expect(html).not.toContain("localhost:3000");
      expect(html).not.toContain("/api/oauth/linkedin/callback\"");
      expect(disabled(html, "Connect LinkedIn")).toBe(true);
    });
    it("an install on http://localhost:<port> gets the three-line box (it does not block); 127.0.0.1, a custom address and unset do not", async () => {
      await person();
      process.env.APP_BASE_URL = "http://localhost:3535";
      jar.headers = new Headers({ host: "localhost:3535", origin: "http://localhost:3535" });
      let html = await render();
      expect(html).toContain("This copy of Spectravo still uses the older address");
      expect(html).toContain("APP_BASE_URL=http://127.0.0.1:3535");
      expect(html).toContain("docker compose up -d");
      expect(html).toContain("sign in once more");
      expect(html).toContain("not confirmed yet");
      expect(html).not.toContain("Connect is blocked");
      for (const base of [BASE, "https://spectravo.example.com", undefined]) {
        if (base === undefined) delete process.env.APP_BASE_URL;
        else process.env.APP_BASE_URL = base;
        html = await render();
        expect(html, String(base)).not.toContain("still uses the older address");
      }
    });
  });

  describe("43: a non-local APP_BASE_URL", () => {
    it("https domain and a bare public IP: Connect is blocked with the SSH tunnel lines; M5_ALLOW_NON_LOOPBACK=1 lifts it; loopback is untouched", async () => {
      const { workspaceId } = await person();
      await saveKeys(workspaceId, { redirectUri: "https://spectravo.example.com/api/oauth/linkedin/callback" });
      for (const [base, host] of [["https://spectravo.example.com", "spectravo.example.com"], ["http://203.0.113.5:3000", "203.0.113.5:3000"]] as const) {
        process.env.APP_BASE_URL = base;
        jar.headers = new Headers({ host, "x-forwarded-proto": base.startsWith("https") ? "https" : "http" });
        const html = await render();
        expect(html, base).toContain("failed sign-ins are rate limited");
        expect(html, base).not.toContain("no rate limiting");
        expect(html, base).toContain("ssh -L 3000:127.0.0.1:3000 you@your-server");
        expect(disabled(html, "Connect LinkedIn"), base).toBe(true);
      }
      process.env.APP_BASE_URL = "https://spectravo.example.com";
      process.env.M5_ALLOW_NON_LOOPBACK = "1";
      jar.headers = new Headers({ host: "spectravo.example.com", "x-forwarded-proto": "https" });
      const html = await render();
      expect(html).not.toContain("failed sign-ins are rate limited");
    });
  });

  describe("the Accounts-side of this page: a connected login, its countdown, and reconnect", () => {
    it("L2: the countdown on this page follows the person's zone (01:30 IST on the next date, ending 13:30 IST the same date: 'today', where UTC would say 'tomorrow')", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const t = new Date();
        t.setUTCHours(20, 0, 0, 0);
        vi.setSystemTime(t);
        const { workspaceId, userId } = await person();
        await saveKeys(workspaceId);
        await connect(workspaceId, userId, { hardExpiresAt: new Date(t.getTime() + 12 * 3_600_000) });
        const html = await render("linkedin", { done: "1" });
        expect(html).toMatch(/Login ends today \([A-Z][a-z]{2}, \d{1,2} [A-Za-z]{3,4} 20\d\d, 13:30 IST\)/);
      } finally {
        vi.useRealTimers();
      }
    });
    it("connected: the name, the days left with the date in the person's zone, the checklist (permission, account, end date), and a Reconnect button", async () => {
      const { workspaceId, userId } = await person();
      await saveKeys(workspaceId);
      const ist = new Date(Date.now() + 330 * 60_000);
      const ends = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 41, 6, 30)); // 12:00 IST, 41 calendar days from today (IST)
      await connect(workspaceId, userId, { hardExpiresAt: ends });
      const html = await render("linkedin", { done: "1" });
      expect(html).toContain("LinkedIn is connected.");
      expect(html).toContain("Connected as");
      expect(html).toContain("<strong>Asha Rao</strong>");
      expect(html).toMatch(/Login ends in 41 days \([A-Z][a-z]{2}, \d{1,2} [A-Z][a-z]{2} 20\d\d, \d\d:\d\d IST\)/);
      expect(html).toContain("Permission to post: LinkedIn says the login may post as you.");
      expect(html).toContain("Account read: Asha Rao.");
      expect(html).toContain("LinkedIn said this login ends on");
      expect(html).toContain("None of this proves a post will work.");
      expect(html).toContain(">Reconnect LinkedIn<");
      expect((html.match(/<details open/g) ?? []).length).toBe(1);
      expect(html.indexOf("<details open")).toBeGreaterThan(html.indexOf("Step 7."));
    });
    it("an answer with no scope words is 'not proven', never a pass", async () => {
      const { workspaceId, userId } = await person();
      await saveKeys(workspaceId);
      await connect(workspaceId, userId, { scopes: null });
      const html = await render();
      expect(html).toContain("LinkedIn did not say which permissions it gave");
      expect(html).not.toContain("Permission to post: LinkedIn says");
    });
    it("an ended login: 'stopped working', one red line in the checklist, Reconnect LinkedIn", async () => {
      const { workspaceId, userId } = await person();
      await saveKeys(workspaceId);
      await connect(workspaceId, userId, { status: "expired", hardExpiresAt: new Date(Date.now() - 86_400_000) });
      const html = await render();
      expect(html).toContain("The saved login stopped working for");
      expect(html).toContain("The saved login stopped working, so nothing about it can be trusted. Press Reconnect LinkedIn.");
      expect(html).not.toContain("Login ends in");
      expect(html).not.toContain("LinkedIn gave Spectravo a login.");
      expect(html).toContain(">Reconnect LinkedIn<");
    });
  });

  describe("65: hostile strings are shown as text, and no secret is ever on the page", () => {
    it("a member name, a Client ID and a keys-page address that are HTML are escaped", async () => {
      const { workspaceId, userId } = await person();
      const nameBomb = "<img src=x onerror=alert(1)>";
      const idBomb = '"><script>alert(2)</script>';
      await saveKeys(workspaceId, { clientId: idBomb });
      await connect(workspaceId, userId, { label: nameBomb });
      const html = await render();
      expect(html).not.toContain("<img");
      expect(html).not.toContain("<script>alert");
      expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
      // the Client ID is never shown at all (L3, S-177): only how many characters it has
      expect(html).toContain("Client ID (saved: 27 characters; paste it again to replace it)");
      expect(html).not.toContain("&lt;script&gt;alert(2)");
    });
    it("the saved Client Secret and the saved login are not in the HTML (the secret box is write-only)", async () => {
      const { workspaceId, userId } = await person();
      await saveKeys(workspaceId);
      await connect(workspaceId, userId);
      const html = await render();
      expect(html).not.toContain(SECRET);
      expect(html).not.toContain("tok-aaaaaaaaaaaaaaaa");
      expect(html).toContain("Client Secret (saved; paste a new one to replace it)");
      expect(html).toContain('type="password"');
    });
  });

  it("L5: 'restart Spectravo' comes with its command wherever the page says it (APP_BASE_URL unset, not a plain address, or sent back with those two codes), and only there", async () => {
    await person();
    const help = 'data-testid="restart-help"';
    const { RESTART_HELP } = await import("@/wizard/address-note");
    delete process.env.APP_BASE_URL;
    const unset = await render();
    expect(unset).toContain(help);
    expect(unset).toContain(RESTART_HELP);
    process.env.APP_BASE_URL = `${BASE}/some/path`;
    expect(await render()).toContain(help);
    process.env.APP_BASE_URL = BASE;
    expect(await render()).not.toContain(help);
    for (const e of ["no_base_url", "bad_base_url"]) expect(await render("linkedin", { e })).toContain(help);
    for (const e of ["bad_keys", "keys_saved", "origin_mismatch"]) expect(await render("linkedin", { e })).not.toContain(help);
    expect((await render("linkedin", { e: "no_base_url" })).split(RESTART_HELP).length - 1).toBe(1);
  });
  it("no session: the page sends the person home", async () => {
    jar.cookies.clear();
    await expect(render()).rejects.toMatchObject({ to: "/" });
  });

  // S-169 L3: pasting the Client Secret into BOTH boxes used to be saved, and the Client ID box then showed the secret back on every visit. Spectravo does
  // not know what a real LinkedIn or X key looks like (a0-facts: not recorded), so it refuses only what it can SEE in the two boxes: the same text twice.
  // A swapped paste is NOT refused (S-177 N1: that rule trapped the person who had saved a swap). And it never shows a saved Client ID back, not even its start.
  describe("L3: the same text in both boxes is refused with a plain sentence; a saved Client ID is never shown back", () => {
    const ID = "86abcdEFGH1234";
    const keysForm = (clientId: string, clientSecret: string, platform = "linkedin") => {
      const f = new FormData();
      f.set("platform", platform);
      f.set("clientId", clientId);
      f.set("clientSecret", clientSecret);
      return f;
    };
    const where = async (f: FormData) => {
      try {
        await actions.saveAppKeysAction(f);
      } catch (e) {
        if (e instanceof Redirected) return e.to;
        throw e;
      }
      throw new Error("the action returned without redirecting");
    };
    const row = async (workspaceId: string) => (await pool.query("select client_id from platform_apps where workspace_id = $1 and platform = 'linkedin'", [workspaceId])).rows[0] as { client_id: string } | undefined;

    it("the secret pasted into BOTH boxes (any spacing) is refused: nothing is saved, and the page says why in plain words without repeating the text", async () => {
      const { workspaceId } = await person();
      for (const [a, b] of [[SECRET, SECRET], [`  ${SECRET}`, `${SECRET}\n`]]) {
        expect(await where(keysForm(a, b))).toBe("/connect/linkedin?e=bad_keys&why=same");
      }
      expect(await row(workspaceId)).toBeUndefined();
      const html = await render("linkedin", { e: "bad_keys", why: "same" });
      expect(html).toContain("The Client ID and the Client Secret you pasted are the same text, so nothing was saved.");
      expect(html).not.toContain(SECRET);
    });
    it("two different keys are saved as before (control)", async () => {
      const { workspaceId } = await person();
      expect(await where(keysForm(ID, SECRET))).toBe("/connect/linkedin?e=keys_saved");
      expect((await row(workspaceId))?.client_id).toBe(ID);
    });
    it("the keys swapped against the SAVED ones are no longer refused: what is pasted is saved (S-177 N1; the full walk is in swap-recovery.int.test.ts)", async () => {
      const { workspaceId } = await person();
      await saveKeys(workspaceId);
      const NEWSECRET = [SECRET, "-new"].join("");
      expect(await where(keysForm(SECRET, ID))).toBe("/connect/linkedin?e=keys_saved"); // both swapped
      expect((await row(workspaceId))?.client_id).toBe(SECRET);
      expect(await where(keysForm(SECRET, NEWSECRET))).toBe("/connect/linkedin?e=keys_saved"); // the saved secret in the ID box
      expect(await where(keysForm("86zzzzNEWID99", ID))).toBe("/connect/linkedin?e=keys_saved"); // the saved ID in the secret box
      expect((await row(workspaceId))?.client_id).toBe("86zzzzNEWID99");
      // and the page never says "nothing was saved" for a swap
      const html = await render("linkedin", { e: "bad_keys", why: "swapped" });
      expect(html).not.toContain("looks like the Client Secret was pasted in the Client ID box");
      expect(html).not.toContain(SECRET);
    });
    it("replacing the keys with really new ones still works", async () => {
      const { workspaceId } = await person();
      await saveKeys(workspaceId);
      expect(await where(keysForm("86newIDnewID99", [SECRET, "-new"].join("")))).toBe("/connect/linkedin?e=keys_saved");
      expect((await row(workspaceId))?.client_id).toBe("86newIDnewID99");
      // the same keys again (a re-save of what is already there) also works: the ID is not the secret
      expect(await where(keysForm("86newIDnewID99", [SECRET, "-new"].join("")))).toBe("/connect/linkedin?e=keys_saved");
    });
    it("a ?why= word without ?e=bad_keys says nothing (a stale or edited address cannot make the page claim that nothing was saved)", async () => {
      await person();
      for (const q of [{ why: "same" }, { e: "keys_saved", why: "same" }, { e: "origin_mismatch", why: "swapped" }]) {
        expect(await render("linkedin", q)).not.toContain("so nothing was saved");
      }
    });
    it("only the two known reasons are ever shown: anything else in ?why= is ignored and never echoed", async () => {
      await person();
      const html = await render("linkedin", { e: "bad_keys", why: "<script>alert(1)</script>" });
      expect(html).not.toContain("<script>alert");
      expect(html).not.toContain("alert(1)");
      expect(html).not.toContain("so nothing was saved");
      expect(html).toContain("does not look right");
    });
    it("a saved Client ID is NEVER in the page, not even its start: the page says how many characters it has; nothing is pre-filled", async () => {
      const { workspaceId } = await person();
      await saveKeys(workspaceId);
      const html = await render();
      expect(html).not.toContain(ID);
      expect(html).not.toContain("86ab");
      expect(html).toContain("Client ID (saved: 14 characters; paste it again to replace it)");
      expect(html).not.toMatch(/<input[^>]*id="cid"[^>]*value=/);
    });
    it("an old save that put the SECRET in the Client ID box (the S-169 L3 state) is not shown back, not even its start; a short saved ID gives only its length too", async () => {
      const a = await person();
      await saveKeys(a.workspaceId, { clientId: SECRET });
      const html = await render();
      expect(html).not.toContain(SECRET);
      expect(html).not.toContain(SECRET.slice(0, 4));
      expect(html).toContain("Client ID (saved: 20 characters; paste it again to replace it)");
      const b = await person();
      await saveKeys(b.workspaceId, { clientId: "short-id-7" });
      const html2 = await render();
      expect(html2).not.toContain("short-id-7");
      expect(html2).toContain("Client ID (saved: 10 characters; paste it again to replace it)");
    });
    it("with no keys saved the box just says 'Client ID' (the X page too)", async () => {
      await person();
      expect(await render()).toContain('placeholder="Client ID"');
      expect(await render("x")).toContain('placeholder="Client ID"');
    });
  });
  it("the X page still shows its own wizard (11 steps) and X's sentences", async () => {
    await person();
    const html = await render("x");
    expect(html).toContain("Connect X: 11 steps, about 15 minutes.");
    expect(html).not.toContain("Company Page");
  });
});
