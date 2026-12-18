// S-152 (S-151 F3): the stop rule of scripts/m5-x-live.mjs, proven at EVERY request position of a full run, not at the ones somebody thought of.
// "Any 401, 402, 403 or 429 stops everything" (the runner's header and the run guide). The sweep first runs the script once against FakeX and counts the
// requests of a full run. Then, for each of the four statuses and for each request position N, it runs the script again with FakeX answering request N with
// that status, and asserts that request N was the LAST one: nothing more is sent to X. Two answers are the rule's own exceptions and are asserted as such:
//   - the 403 on the X4 post (the duplicate test is MEANT to be refused: that is an answer, not a stop), and
//   - a 401 on the OLD refresh token at the very end (X refusing it is the expected answer; there is nothing after it anyway).
// FakeX only (127.0.0.1); the real X is never contacted. The person at the terminal is this test (y to every send and delete, n to the final revoke).
import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FakeX } from "@/test-support/fake-x";

const REPO = path.resolve(__dirname, "..", "..");
const SCRIPT = path.join(REPO, "scripts", "m5-x-live.mjs");

type Run = { requests: Array<{ method: string; url: string }>; out: string; code: number | null };

async function run(inject?: { n: number; status: number }): Promise<Run> {
  const fake = new FakeX();
  await fake.start();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "m5-x-sweep-"));
  try {
    const t = fake.issueTokens();
    fs.writeFileSync(path.join(dir, "x.json"), JSON.stringify({ platform: "x", access_token: t.accessToken, expires_in: 7200, scope: t.scope, saved_at: new Date().toISOString(), refresh_token: t.refreshToken, scope_field_present: true, redirect_host: "127.0.0.1" }));
    if (inject) fake.hook = (n) => (n === inject.n ? { status: inject.status, headers: { "x-rate-limit-reset": "1797600000" }, body: { title: "synthetic", detail: `synthetic ${inject.status}` } } : undefined);
    const clean = { ...process.env } as Record<string, string | undefined>;
    for (const k of Object.keys(clean)) if (k.startsWith("M5_") || k === "NODE_ENV" || k === "SPECTRAVO_M5_DIR") delete clean[k];
    const env = { ...clean, NODE_ENV: "test", M5_TEST_BASE: fake.url, SPECTRAVO_M5_DIR: dir, M5_CLIENT_ID: fake.clientId, M5_CLIENT_SECRET: fake.clientSecret, M5_TEST_GAP_MS: "0", M5_TEST_TIME_SCALE: "0.001" } as NodeJS.ProcessEnv;
    const child = spawn(process.execPath, [SCRIPT], { env });
    let out = "", answered = 0;
    child.stdout.on("data", (c) => {
      out += c;
      const last = out.slice(out.lastIndexOf("\n") + 1);
      const prompts = out.split("\n").filter((l) => l.startsWith("? ")).length;
      if (!last.startsWith("? ") || prompts <= answered) return;
      answered = prompts;
      // go, y to everything, nothing typed at the Usage questions, n to the final revoke (a revoke is its own step and is not part of the rule)
      child.stdin.write(`${/Type go/.test(last) ? "go" : /dollars did/.test(last) ? "" : /revoke the token at X/i.test(last) ? "n" : "y"}\n`);
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error(`sweep run did not finish (inject ${JSON.stringify(inject)}):\n${out}`)); }, 90_000);
      child.on("close", (c) => { clearTimeout(timer); resolve(c); });
    });
    return { requests: fake.requests.map((r) => ({ method: r.method, url: r.url.split("?")[0] })), out, code };
  } finally {
    await fake.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("S-151 F3: the stop rule holds at every request position of a full run", () => {
  it("a full run, then every position x {401, 402, 403, 429}: the failed request is the last one (X4's duplicate 403 and the old refresh token's 401 are the two named exceptions)", async () => {
    const base = await run();
    expect(base.code).toBe(0);
    const positions = base.requests.map((r, i) => ({ n: i + 1, label: `${r.method} ${r.url}` }));
    expect(positions.length).toBeGreaterThanOrEqual(20);
    // the refresh (X0) and the old-refresh proof are both in the sweep: they are the two token-endpoint calls
    const tokenAt = positions.filter((p) => p.label === "POST /2/oauth2/token").map((p) => p.n);
    expect(tokenAt).toHaveLength(2);
    const x4At = positions.filter((p) => p.label === "POST /2/tweets").map((p) => p.n)[3];
    expect(x4At).toBeGreaterThan(0);

    const cases = positions.flatMap((p) => [401, 402, 403, 429].map((status) => ({ ...p, status })));
    const bad: string[] = [];
    let done = 0;
    for (let i = 0; i < cases.length; i += 4) {
      const batch = cases.slice(i, i + 4);
      const results = await Promise.all(batch.map((c) => run({ n: c.n, status: c.status })));
      batch.forEach((c, k) => {
        const r = results[k];
        done++;
        const isX4Duplicate = c.n === x4At && c.status === 403;
        const isOldRefresh401 = c.n === tokenAt[1] && c.status === 401;
        if (isX4Duplicate) {
          // the rule's exception: X4's 403 is an answer, the session goes on (the deletes and reads after it)
          if (r.requests.length <= c.n) bad.push(`#${c.n} ${c.label} ${c.status}: the X4 duplicate answer should not stop the session`);
          return;
        }
        if (r.requests.length !== c.n) bad.push(`#${c.n} ${c.label} ${c.status}: ${r.requests.length - c.n} more request(s) after it: ${r.requests.slice(c.n).map((q) => `${q.method} ${q.url}`).join(", ")}`);
        if (!isOldRefresh401 && !/STOPPED:/.test(r.out)) bad.push(`#${c.n} ${c.label} ${c.status}: no plain "STOPPED:" message`);
      });
    }
    expect(done).toBe(positions.length * 4);
    expect(bad).toEqual([]);
  }, 600_000);

  it("402, 403 and 429 on the X0 refresh stop the session and the verdict for the refresh answer's shape says NOT TESTED (a rate limit says nothing about the shape)", async () => {
    for (const status of [402, 403, 429]) {
      const base = await run();
      const refreshAt = base.requests.findIndex((r) => r.url === "/2/oauth2/token") + 1;
      expect(refreshAt, "the refresh is request 4 of a full run").toBe(4);
      const r = await run({ n: refreshAt, status });
      expect(r.requests.length, `HTTP ${status}`).toBe(refreshAt);
      expect(r.requests.filter((q) => q.method === "POST" && q.url === "/2/tweets"), `HTTP ${status}: no post`).toHaveLength(0);
      expect(r.out, `HTTP ${status}`).toContain("STOPPED:");
      expect(r.out).toMatch(new RegExp(`XA-04 +F3 +refresh_shape +NOT TESTED`));
      expect(r.out).not.toMatch(/XA-04 +F3 +refresh_shape +REFUTED/);
    }
  }, 120_000);
});
