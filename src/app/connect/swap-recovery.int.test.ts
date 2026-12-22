import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";

// M5a A4, S-177 N1 + L1: a person can ALWAYS save what they paste and put a mistake right.
//
// S-175 N1: the S-169 L3 fix refused a paste when a box held the OTHER saved key. After a FIRST-time swap the saved pair is the wrong one, so the
// correct paste looked "swapped" and was refused for ever. Daksh decided: no swap refusal. Spectravo cannot tell a swap without knowing what a real
// key looks like (UNKNOWN in a0-facts), so it only refuses what it can see in the two boxes themselves (empty, space, quote, too long, the same text
// twice). These walks use the real page, the real Server Actions, FakeLinkedIn and Postgres: Save keys -> Connect -> callback -> page.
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

const PORT = 3577;
const BASE = `http://127.0.0.1:${PORT}`;

describe.skipIf(!url)("S-177 N1: a mistaken paste can always be put right", () => {
  const li = new FakeLinkedIn();
  let pool: import("pg").Pool;
  let auth: typeof import("@/lib/auth");
  let apps: typeof import("@/lib/platform-apps");
  let actions: typeof import("./actions");
  let Page: typeof import("./[platform]/page").default;
  let route: typeof import("@/lib/oauth/callback-route");
  const made: string[] = [];
  const consoleText: string[] = [];
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    await li.start();
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    for (const k of ["APP_BASE_URL", "M5_ALLOW_NON_LOOPBACK", "LINKEDIN_BASE_URL", "ENCRYPTION_KEY"]) saved[k] = process.env[k];
    process.env.LINKEDIN_BASE_URL = li.url;
    for (const m of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void consoleText.push(a.map((x) => (x instanceof Error ? `${x.name}:${x.message}:${x.stack}` : typeof x === "string" ? x : JSON.stringify(x))).join(" ")));
    }
    pool = (await import("@/lib/db")).getPool();
    auth = await import("@/lib/auth");
    apps = await import("@/lib/platform-apps");
    actions = await import("./actions");
    Page = (await import("./[platform]/page")).default;
    route = await import("@/lib/oauth/callback-route");
  }, 60_000);
  afterAll(async () => {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    for (const ws of made) await pool.query("delete from workspaces where id = $1", [ws]);
    await li.stop();
  });
  beforeEach(() => {
    process.env.APP_BASE_URL = BASE;
    delete process.env.M5_ALLOW_NON_LOOPBACK;
    jar.headers = new Headers({ host: `127.0.0.1:${PORT}`, origin: BASE });
  });

  async function person() {
    const workspaceId = (await pool.query("insert into workspaces (name) values ('s177') returning id")).rows[0].id as string;
    made.push(workspaceId);
    const userId = (await pool.query("insert into users (workspace_id, email, timezone) values ($1, $2, 'Asia/Kolkata') returning id", [workspaceId, `s177-${randomUUID()}@example.test`])).rows[0].id as string;
    jar.cookies.clear();
    await auth.startSession(userId, workspaceId);
    return { workspaceId, userId };
  }
  const render = async (q: { e?: string; done?: string; why?: string } = {}, platform = "linkedin") =>
    renderToStaticMarkup((await Page({ params: Promise.resolve({ platform }), searchParams: Promise.resolve(q) })) as ReactNode as never);
  const form = (o: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(o)) f.set(k, v);
    return f;
  };
  async function where(fn: (f: FormData) => Promise<unknown>, f: FormData): Promise<string> {
    try {
      await fn(f);
    } catch (e) {
      if (e instanceof Redirected) return e.to;
      throw e;
    }
    throw new Error("the action returned without redirecting");
  }
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
  const save = (clientId: string, clientSecret: string, platform = "linkedin") => where(actions.saveAppKeysAction, form({ platform, clientId, clientSecret }));
  const savedId = async (ws: string, platform = "linkedin") => (await pool.query("select client_id from platform_apps where workspace_id = $1 and platform = $2", [ws, platform])).rows[0]?.client_id as string | undefined;
  const which = (v: string | undefined) => (v === undefined ? "(nothing)" : v === li.clientId ? "the ID" : v === li.clientSecret ? "THE SECRET" : `other(${v.length})`);
  const query = (to: string) => Object.fromEntries(new URL(to, BASE).searchParams) as { e?: string; done?: string; why?: string };
  const connectButton = (html: string) => (html.match(/<button[^>]*>((?:Connect|Reconnect) LinkedIn)<\/button>/) ?? [])[0] ?? "(no button)";
  const idBox = (html: string) => html.match(/<input id="cid"[^>]*>/)?.[0] ?? "";
  /** Presses Connect, answers LinkedIn's consent page, and returns where the callback sends the person. "refused" = the fake would not even start. */
  async function connect(): Promise<string> {
    const to = await where(actions.startOAuthAction, form({ platform: "linkedin" }));
    if (!to.startsWith("http")) return to;
    const au = new URL(to);
    const { code, state } = li.consent(to);
    const res = await route.callbackResponse(new Request(`${au.searchParams.get("redirect_uri")}?code=${code}&state=${state}`), "linkedin");
    return res.headers.get("location") ?? `(status ${res.status}, no location)`;
  }

  describe("N1: the first-time swap, then the correct paste", () => {
    it("swap -> Save keys works -> Connect is refused by LinkedIn ('keys not accepted') -> the correct paste is saved (keys_saved) -> Connect works", async () => {
      const w = await person();
      // 1. nothing saved yet: the person pastes the secret in the ID box and the ID in the secret box (Spectravo cannot see this: it knows no key shape)
      expect(await save(li.clientSecret, li.clientId)).toBe("/connect/linkedin?e=keys_saved");
      expect(which(await savedId(w.workspaceId))).toBe("THE SECRET");
      // 2. Connect: LinkedIn refuses the keys; the person is told so in the plain 'keys' sentence and sent back to the page
      expect(await connect()).toBe("/connect/linkedin?e=keys");
      // 3. step 6 says "copy them again": the correct paste is SAVED (this was refused as 'swapped' on 4917df2)
      const to = await save(li.clientId, li.clientSecret);
      expect(to).toBe("/connect/linkedin?e=keys_saved");
      expect(which(await savedId(w.workspaceId))).toBe("the ID");
      const html = await render(query(to));
      expect(text(html)).not.toContain("Nothing was saved");
      expect(connectButton(html)).not.toContain("disabled");
      // 4. Connect now works end to end
      expect(await connect()).toBe("/connect/linkedin?done=1");
      expect(text(await render({ done: "1" }))).toMatch(/Connected as /);
      // nothing the person pasted reached the console
      expect(consoleText.some((t) => t.includes(li.clientSecret))).toBe(false);
    });
    it("any spacing, and the correct paste twice, and a regenerated secret with the same ID: all saved", async () => {
      const w = await person();
      await save(li.clientSecret, li.clientId);
      expect(await save(` ${li.clientId}`, `${li.clientSecret} `)).toBe("/connect/linkedin?e=keys_saved");
      expect(await save(li.clientId, li.clientSecret)).toBe("/connect/linkedin?e=keys_saved");
      expect(await save(li.clientId, [li.clientSecret, "-regenerated"].join(""))).toBe("/connect/linkedin?e=keys_saved");
      expect(which(await savedId(w.workspaceId))).toBe("the ID");
    });
    it("the swap can happen again and again: every paste is saved, the last one counts", async () => {
      const w = await person();
      for (const [a, b, want] of [
        [li.clientId, li.clientSecret, "the ID"],
        [li.clientSecret, li.clientId, "THE SECRET"],
        [li.clientId, li.clientSecret, "the ID"],
        [li.clientSecret, li.clientId, "THE SECRET"],
        [li.clientId, li.clientSecret, "the ID"],
      ] as const) {
        expect(await save(a, b)).toBe("/connect/linkedin?e=keys_saved");
        expect(which(await savedId(w.workspaceId))).toBe(want);
      }
      expect(await connect()).toBe("/connect/linkedin?done=1");
    });
    it("the old stored swapped row (saved before S-169: secret as ID, ID as secret): the correct paste is saved and Connect works", async () => {
      const w = await person();
      await apps.saveAppKeys({ workspaceId: w.workspaceId, platform: "linkedin", clientId: li.clientSecret, clientSecret: li.clientId, redirectUri: `${BASE}/api/oauth/linkedin/callback` });
      expect(await connect()).toBe("/connect/linkedin?e=keys");
      expect(await save(li.clientId, li.clientSecret)).toBe("/connect/linkedin?e=keys_saved");
      expect(which(await savedId(w.workspaceId))).toBe("the ID");
      expect(await connect()).toBe("/connect/linkedin?done=1");
    });
    it("the old stored 'secret in BOTH boxes' row (S-169 B5): the correct paste is saved and Connect works", async () => {
      const w = await person();
      await apps.saveAppKeys({ workspaceId: w.workspaceId, platform: "linkedin", clientId: li.clientSecret, clientSecret: li.clientSecret, redirectUri: `${BASE}/api/oauth/linkedin/callback` });
      expect(await save(li.clientId, li.clientSecret)).toBe("/connect/linkedin?e=keys_saved");
      expect(await connect()).toBe("/connect/linkedin?done=1");
    });
    it("the swap is accepted over a CORRECT saved pair too (what is pasted is what is saved), and the person can put it right again", async () => {
      const w = await person();
      await save(li.clientId, li.clientSecret);
      expect(await save(li.clientSecret, li.clientId)).toBe("/connect/linkedin?e=keys_saved");
      expect(which(await savedId(w.workspaceId))).toBe("THE SECRET");
      expect(await save(li.clientId, li.clientSecret)).toBe("/connect/linkedin?e=keys_saved");
      expect(await connect()).toBe("/connect/linkedin?done=1");
    });
    it("X: the same - a swapped save is accepted and the correct paste after it is saved", async () => {
      const w = await person();
      expect(await save("x-client-id-0001", "x-secret-aaaaaaaa-0001", "x")).toBe("/connect/x?e=keys_saved");
      expect(await save("x-secret-aaaaaaaa-0001", "x-client-id-0001", "x")).toBe("/connect/x?e=keys_saved");
      expect(await savedId(w.workspaceId, "x")).toBe("x-secret-aaaaaaaa-0001");
      expect(await save("x-client-id-0001", "x-secret-aaaaaaaa-0001", "x")).toBe("/connect/x?e=keys_saved");
      expect(await savedId(w.workspaceId, "x")).toBe("x-client-id-0001");
    });
  });

  describe("what is still refused (it can be seen in the two boxes themselves)", () => {
    it("the same text in both boxes: nothing is saved and the page says why; an old saved pair stays", async () => {
      const w = await person();
      for (const [a, b] of [[li.clientSecret, li.clientSecret], [`  ${li.clientId}`, `${li.clientId}\n`]]) expect(await save(a, b)).toBe("/connect/linkedin?e=bad_keys&why=same");
      expect(await savedId(w.workspaceId)).toBeUndefined();
      expect(await save(li.clientId, li.clientSecret)).toBe("/connect/linkedin?e=keys_saved");
      expect(await save(li.clientSecret, li.clientSecret)).toBe("/connect/linkedin?e=bad_keys&why=same");
      expect(await savedId(w.workspaceId)).toBe(li.clientId);
      const html = await render({ e: "bad_keys", why: "same" });
      expect(text(html)).toContain("The Client ID and the Client Secret you pasted are the same text, so nothing was saved.");
      expect(html).not.toContain(li.clientSecret);
      expect(await save(li.clientSecret, li.clientSecret, "x")).toBe("/connect/x?e=bad_keys&why=same");
    });
    it("empty, a space, a quote: refused as before, for both platforms", async () => {
      const w = await person();
      for (const platform of ["linkedin", "x"]) {
        for (const [a, b] of [["", li.clientSecret], [li.clientId, ""], ["has space", li.clientSecret], [li.clientId, 'quo"te'], [li.clientId, "it's"]]) {
          expect(await save(a, b, platform)).toBe(`/connect/${platform}?e=bad_keys`);
        }
        expect(await savedId(w.workspaceId, platform)).toBeUndefined();
      }
    });
    it("a '?why=swapped' address says nothing special any more: the page never claims a swap, whatever the address bar holds", async () => {
      await person();
      const html = text(await render({ e: "bad_keys", why: "swapped" }));
      expect(html).not.toMatch(/pasted in the Client ID box|looks like the Client Secret|swapped/i);
      expect(html).toContain("does not look right");
    });
  });

  describe("L3 display rule: the Client ID box says only how many characters are saved", () => {
    const hint = (html: string) => idBox(html).match(/placeholder="([^"]*)"/)?.[1] ?? "";
    it("length only: no part of a saved value is shown, for a saved ID, a saved SECRET (a swap), either platform", async () => {
      const w = await person();
      await save(li.clientId, li.clientSecret);
      expect(hint(await render({ e: "keys_saved" }))).toBe(`Client ID (saved: ${li.clientId.length} characters; paste it again to replace it)`);
      await save(li.clientSecret, li.clientId);
      const swapped = await render({ e: "keys_saved" });
      expect(hint(swapped)).toBe(`Client ID (saved: ${li.clientSecret.length} characters; paste it again to replace it)`);
      // an odd value (no English word in it): not even 4 consecutive characters of the saved SECRET appear anywhere in the Client ID box
      const odd = ["Zq9Xv", "7Kp2Lm", "4Wt8Rn5"].join("");
      await save(odd, li.clientId);
      const oddBox = idBox(await render({ e: "keys_saved" }));
      expect(oddBox).toContain(`saved: ${odd.length} characters;`);
      for (let i = 0; i + 4 <= odd.length; i++) expect(oddBox).not.toContain(odd.slice(i, i + 4));
      expect(swapped).not.toContain(li.clientSecret);
      expect(idBox(swapped)).not.toMatch(/value=/);
      expect(w.workspaceId).toBeTruthy();
      await person();
      await save("x-secret-aaaaaaaa-0001", "x-client-id-0001", "x");
      const xHtml = await render({}, "x");
      expect(hint(xHtml)).toBe("Client ID (saved: 22 characters; paste it again to replace it)");
      expect(xHtml).not.toContain("x-secre");
    });
    it("no refusal, no notice and no address carries a pasted value; the console has none either", async () => {
      await person();
      const tos = [await save(li.clientSecret, li.clientId), await save(li.clientId, li.clientSecret), await save(li.clientSecret, li.clientSecret)];
      for (const to of tos) {
        expect(to).not.toContain(li.clientSecret);
        expect(to).not.toContain(li.clientId);
        expect(await render(query(to))).not.toContain(li.clientSecret);
      }
      expect(consoleText.some((t) => t.includes(li.clientSecret))).toBe(false);
    });
  });

  describe("Save keys never reads the saved keys (source guard)", () => {
    it("the action has no `swapped` word, does not decrypt the saved keys, and keyMix takes the two boxes only", async () => {
      const src = readFileSync("src/app/connect/actions.ts", "utf8");
      expect(src).not.toMatch(/swapped/);
      expect(src).not.toMatch(/getAppCredentials/);
      const model = await import("@/wizard/wizard-model");
      expect(model.keyMix.length).toBe(1);
      expect(model.keyMixText("swapped")).toBeNull();
    });
  });

  // L1 (S-175, mutant N3): after ENCRYPTION_KEY changes the saved secret cannot be decrypted. Saving new keys is then the ONLY way back.
  describe("L1: the saved secret cannot be decrypted (ENCRYPTION_KEY changed)", () => {
    it("Save keys still saves the new keys, the page still renders, and Connect works with them", async () => {
      const w = await person();
      await save(li.clientId, li.clientSecret);
      const oldKey = process.env.ENCRYPTION_KEY;
      process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64");
      try {
        // the stored secret really cannot be read now
        await expect(apps.getAppCredentials(w.workspaceId, "linkedin")).rejects.toThrow();
        // the page still opens (it never decrypts) and the person can press Replace keys
        const html = await render();
        expect(html).toContain("Replace keys");
        // saving new keys is accepted: it does not need to read the old secret
        expect(await save(li.clientId, li.clientSecret)).toBe("/connect/linkedin?e=keys_saved");
        const creds = await apps.getAppCredentials(w.workspaceId, "linkedin");
        expect(creds?.clientId).toBe(li.clientId);
        expect(creds?.clientSecret).toBe(li.clientSecret);
        expect(await connect()).toBe("/connect/linkedin?done=1");
        // the same-text check still applies in this state
        expect(await save(li.clientSecret, li.clientSecret)).toBe("/connect/linkedin?e=bad_keys&why=same");
      } finally {
        process.env.ENCRYPTION_KEY = oldKey;
      }
    });
    it("X as well", async () => {
      const w = await person();
      await save("x-client-id-0001", "x-secret-aaaaaaaa-0001", "x");
      const oldKey = process.env.ENCRYPTION_KEY;
      process.env.ENCRYPTION_KEY = randomBytes(32).toString("base64");
      try {
        expect(await save("x-client-id-0002", "x-secret-aaaaaaaa-0002", "x")).toBe("/connect/x?e=keys_saved");
        expect((await apps.getAppCredentials(w.workspaceId, "x"))?.clientSecret).toBe("x-secret-aaaaaaaa-0002");
      } finally {
        process.env.ENCRYPTION_KEY = oldKey;
      }
    });
  });
});
