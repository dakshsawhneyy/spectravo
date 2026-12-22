// Tests for scripts/m5-x-live.mjs (B0, design 11b X0-X5). The script runs for real as a child process. X is FakeX (src/test-support/fake-x.ts: SYNTHETIC,
// 127.0.0.1); the real X is never contacted (the script itself refuses any other test base). The "person at the terminal" is this test: it answers each
// prompt through the script's stdin. What these tests prove is that OUR script keeps its rules; what the verdicts say about X can only be learned live.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isInside } from "../../scripts/m5-cleanup.mjs";
import { FakeX, type World } from "@/test-support/fake-x";

const REPO = path.resolve(__dirname, "..", "..");
const SCRIPT = path.join(REPO, "scripts", "m5-x-live.mjs");

type Rule = [RegExp, string | (() => string)];
type Result = { out: string; err: string; code: number | null };

vi.setConfig({ testTimeout: 60_000 });
describe("scripts/m5-x-live.mjs (against FakeX only)", () => {
  let fake: FakeX;
  let dir: string;
  let tokens: { accessToken: string; refreshToken: string; scope: string };
  let env: Record<string, string>;
  const tokenFile = () => path.join(dir, "x.json");
  const results = () => JSON.parse(fs.readFileSync(path.join(dir, "b0-results.json"), "utf8"));

  beforeEach(async () => {
    fake = new FakeX();
    await fake.start();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "m5-x-live-test-"));
    tokens = fake.issueTokens();
    writeTokenFile();
    env = { NODE_ENV: "test", M5_TEST_BASE: fake.url, SPECTRAVO_M5_DIR: dir, M5_CLIENT_ID: fake.clientId, M5_CLIENT_SECRET: fake.clientSecret, M5_TEST_GAP_MS: "0", M5_TEST_TIME_SCALE: "0.001" };
  });
  afterEach(async () => {
    await fake.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  function writeTokenFile(over: Record<string, unknown> = {}) {
    fs.writeFileSync(tokenFile(), JSON.stringify({ platform: "x", access_token: tokens.accessToken, expires_in: 7200, scope: tokens.scope, saved_at: new Date().toISOString(), refresh_token: tokens.refreshToken, scope_field_present: true, redirect_host: "127.0.0.1", ...over }));
  }

  /** What the console Usage page would show: the change in what the FAKE billed since the last time it was asked. */
  function usageMeter() {
    let last = 0;
    return () => { const now = fake.spentUsd(); const d = now - last; last = now; return d.toFixed(3); };
  }
  /** Start the script, then answer every prompt ("? ..." on a line of its own, no newline) from `rules` (first match; default "n"). */
  function session(rules: Rule[], extraEnv: Record<string, string | undefined> = {}, opts: { stdin?: boolean; noTestEnv?: boolean } = {}): Promise<Result> {
    const clean = { ...process.env } as Record<string, string | undefined>;
    for (const k of Object.keys(clean)) if (k.startsWith("M5_") || k === "NODE_ENV" || k === "SPECTRAVO_M5_DIR") delete clean[k];
    const e = opts.noTestEnv ? { SPECTRAVO_M5_DIR: dir } : { ...env, ...extraEnv };
    const child = spawn(process.execPath, [SCRIPT], { env: { ...clean, ...e } as NodeJS.ProcessEnv });
    let out = "", err = "", answered = 0;
    const prompts = () => out.split("\n").filter((l) => l.startsWith("? ")).length;
    const maybeAnswer = () => {
      if (opts.stdin === false) return;
      const last = out.slice(out.lastIndexOf("\n") + 1);
      if (!last.startsWith("? ") || prompts() <= answered) return;
      answered = prompts();
      const hit = rules.find(([re]) => re.test(last));
      const a = hit ? (typeof hit[1] === "function" ? hit[1]() : hit[1]) : "n";
      child.stdin.write(`${a}\n`);
    };
    child.stdout.on("data", (c) => { out += c; maybeAnswer(); });
    child.stderr.on("data", (c) => (err += c));
    if (opts.stdin === false) child.stdin.end();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error(`script did not finish; output so far:\n${out}`)); }, 60_000);
      child.on("close", (code) => { clearTimeout(timer); resolve({ out, err, code }); });
    });
  }
  /** A person who says yes to everything the plan asks, types the Usage numbers the fake would bill, and revokes at the end. */
  function yesRules(over: Rule[] = []): Rule[] {
    const meter = usageMeter();
    return [
      ...over,
      [/Type go/, "go"],
      [/dollars did deleting/, () => fake.world.deleteUsd.toFixed(3)],
      [/dollars did/, () => meter()],
      [/revoke the token at X/i, "y"],
      [/.*/, "y"],
    ];
  }
  const tweetPosts = () => fake.requests.filter((r) => r.method === "POST" && r.url === "/2/tweets");
  const deletes = () => fake.requests.filter((r) => r.method === "DELETE");
  const tableOf = (out: string) => Object.fromEntries([...out.matchAll(/^(XA-\d\d)\s+F\d+\s+\w+\s+(CONFIRMED|REFUTED|NOT TESTED)\s+(.*)$/gm)].map((m) => [m[1], { status: m[2], evidence: m[3] }]));
  const noSecretIn = (r: Result, extra: string[] = []) => {
    const files = ["b0-results.json", "b0-summary.txt"].map((n) => (fs.existsSync(path.join(dir, n)) ? fs.readFileSync(path.join(dir, n), "utf8") : ""));
    const all = [r.out, r.err, ...files].join("\n");
    for (const s of [...fake.issued, fake.clientSecret, ...extra]) expect(all, `leaked ${s.slice(0, 8)}...`).not.toContain(s);
  };

  /** S-151 F5: the two files the run leaves behind hold no handle and no account id (the guide and the runner both say so). Checked on every file in the folder, not just the two names. */
  const noHandleIn = () => {
    const files = fs.readdirSync(dir).filter((n) => n.startsWith("b0-"));
    expect(files.sort()).toEqual(["b0-results.json", "b0-summary.txt"]);
    for (const n of files) {
      const text = fs.readFileSync(path.join(dir, n), "utf8");
      expect(text, `${n} holds the handle`).not.toContain(fake.account.username);
      expect(text, `${n} holds the account id`).not.toContain(fake.account.id);
      expect(text, `${n} holds an address with a handle`).not.toMatch(/x\.com\/[A-Za-z0-9_]+\/status/);
    }
  };

  it("happy path: every step runs, X4 is refused as a duplicate (not a stop), all 21 assumptions get a verdict, nothing is left online, no secret in any output", async () => {
    const r = await session(yesRules());
    expect(r.code).toBe(0);
    expect(tweetPosts().length).toBe(4); // X1, X2, X3, X4
    expect(fake.tweets.size).toBe(0); // X1-X3 created and deleted; X4 was refused
    expect(deletes().length).toBe(3);
    const t = tableOf(r.out);
    expect(Object.keys(t).length).toBe(21);
    for (const [id, v] of Object.entries(t)) expect(v.status, `${id}: ${v.evidence}`).toBe("CONFIRMED"); // in the world the design hopes for, every check says so
    expect(r.out).toContain("Total: 21 confirmed, 0 refuted, 0 not tested (of 21).");
    expect(r.out).toContain("Nothing was written into assumptions.json");
    expect(r.out).toContain("None. Every post that was sent has been deleted.");
    expect(fs.existsSync(tokenFile())).toBe(false); // the revoke step deleted it
    noSecretIn(r);
    expect(isInside(REPO, dir)).toBe(false);
    for (const x of fake.requests) for (const s of [...fake.issued, fake.clientSecret]) expect(x.url).not.toContain(s);
  });

  it("asks 'send? y/N' before EVERY post, in order X1, X2, X3, X4, and an n sends nothing", async () => {
    const r = await session(yesRules());
    const asks = [...r.out.matchAll(/\? send\? y\/N {3}\((X\d)\)/g)].map((m) => m[1]);
    expect(asks).toEqual(["X1", "X2", "X3", "X4"]);
    fake.requests.length = 0;
    writeTokenFile({ access_token: (tokens = fake.issueTokens()).accessToken, refresh_token: tokens.refreshToken }); // the first run's revoke deleted the file
    fs.rmSync(path.join(dir, "b0-results.json"), { force: true });
    const none = await session([[/Type go/, "go"], [/developer app/, "y"], [/refresh the token now/, "n"], [/send\?/, "n"]]);
    expect(none.code).toBe(0);
    expect(tweetPosts().length).toBe(0);
    expect(deletes().length).toBe(0);
    expect(none.out).toContain("X1: not sent (you did not type y).");
  });

  it("a post is sent only after a y: type-ahead that arrived before the question was shown never answers it", async () => {
    const clean = { ...process.env } as Record<string, string | undefined>;
    for (const k of Object.keys(clean)) if (k.startsWith("M5_") || k === "NODE_ENV" || k === "SPECTRAVO_M5_DIR") delete clean[k];
    const child = spawn(process.execPath, [SCRIPT], { env: { ...clean, ...env } as NodeJS.ProcessEnv });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stdin.write("go\ny\ny\ny\ny\ny\ny\n"); // all typed before any question is on the screen
    child.stdin.end();
    await new Promise((r) => child.on("close", r));
    expect(out).toContain("earlier typing ignored");
    expect(tweetPosts().length).toBe(0);
  });

  it("deletes only on y: n to every delete leaves the posts online and lists them with the by-hand steps", async () => {
    const r = await session(yesRules([[/delete this post\?/, "n"]]));
    expect(deletes().length).toBe(0);
    expect(fake.tweets.size).toBe(3);
    expect(r.out).toContain("==== Posts still online ====");
    expect(r.out).toMatch(/X1 {2}https:\/\/x\.com\/fake_poster\/status\/\d+/);
    expect(r.out).toContain("delete by hand:");
    expect(r.out).toContain("NOT deleted (you did not type y). It stays online.");
    expect(results().still_online.length).toBe(3);
    noSecretIn(r);
    // S-151 F5: the screen shows the address (the person has to find the posts); the FILES keep only the post id, so the handle is not saved
    expect(r.out).toContain(`https://x.com/${fake.account.username}/status/`);
    expect(results().still_online.every((p: Record<string, unknown>) => Object.keys(p).sort().join() === "id,post_id" && /^\d{19}$/.test(String(p.post_id)))).toBe(true);
    noHandleIn();
    expect(fs.readFileSync(path.join(dir, "b0-summary.txt"), "utf8")).toContain("no tokens, no account id or handle in this file");
  });
  it("S-151 F5: no handle and no account id in either file after a stop, an unknown outcome or a 404 delete either (the summary file too)", async () => {
    fake.postQueue = ["ok", "store-then-500"];
    fake.hook = (_n, req) => (req.method === "DELETE" ? { status: 404, body: { title: "Not Found Error", status: 404 } } : undefined);
    await session(yesRules());
    noHandleIn();
    expect(results().still_online.length).toBeGreaterThan(0);
  });

  for (const status of [401, 402, 403, 429]) {
    it(`a ${status} on a post stops the session: no more posts, no deletes, a plain message, X1 stays on the still-online list when it was the second post`, async () => {
      fake.postQueue = ["ok", { status, body: { title: "synthetic", detail: `synthetic ${status}` } }];
      const r = await session(yesRules());
      expect(r.code).toBe(2);
      expect(r.out).toContain("STOPPED:");
      expect(tweetPosts().length).toBe(2); // X1 and the refused X2; nothing after
      expect(deletes().length).toBe(0); // X said no: no further call is made, the posts are listed for deleting by hand
      expect(r.out).toMatch(/X1 {2}https:\/\/x\.com\//);
      noSecretIn(r);
    });
  }
  it("a 403 that is client-not-enrolled names step 4", async () => {
    fake.postQueue = [{ status: 403, body: { title: "Client Forbidden", type: "https://api.twitter.com/2/problems/client-forbidden", detail: "client-not-enrolled" } }];
    const r = await session(yesRules());
    expect(r.out).toContain("client-not-enrolled: the app must be Pay-per-use + Production, wizard step 4");
    expect(tweetPosts().length).toBe(1);
  });
  it("a 401, 402, 403 or 429 on a READ also stops everything (the first call after the token check)", async () => {
    for (const status of [401, 402, 403, 429]) {
      fake.requests.length = 0;
      writeTokenFile({ access_token: (tokens = fake.issueTokens()).accessToken, refresh_token: tokens.refreshToken });
      let n = 0;
      fake.hook = (_n, req) => (req.url.startsWith("/2/usage/credits") && ++n === 1 ? { status, body: { title: "synthetic" } } : undefined);
      const r = await session(yesRules([[/revoke the token at X/i, "n"]]));
      expect(r.code, String(status)).toBe(2);
      expect(tweetPosts().length, String(status)).toBe(0);
      fake.hook = null;
    }
  });

  it("a lost answer is never re-sent: one POST, the outcome is 'unknown, check x.com by hand', and the person must say y to go on", async () => {
    fake.postQueue = ["store-then-drop"];
    const r = await session(yesRules([[/go on with the next step/, "n"]]));
    expect(tweetPosts().length).toBe(1);
    expect(r.out).toContain("X1: unknown, check x.com by hand");
    expect(r.out).toContain("It is NOT sent again.");
    expect(r.out).toContain("Stopped by you after X1 (outcome unknown).");
    expect(results().obs.posts.X1.outcome).toBe("unknown");
    // the post exists at X but we do not have its id: the summary says so and tells the person where to look
    expect(r.out).toContain('Look on your profile on x.com for text starting "Spectravo test"');
  });
  it("a 5xx with the post created is also 'unknown', never re-sent, even when the person says y to go on (the next POST is X2, not X1 again)", async () => {
    fake.postQueue = ["store-then-500"];
    const r = await session(yesRules());
    const texts = tweetPosts().map((p) => (JSON.parse(p.body) as { text: string }).text);
    expect(texts.filter((t) => t === "Spectravo test X1, please ignore.").length).toBeLessThanOrEqual(1 + 1); // X1 once; X4 (same words, a deliberate duplicate test) is skipped because X1 is not online
    expect(texts[0]).toBe("Spectravo test X1, please ignore.");
    expect(texts.length).toBe(3); // X1 (unknown), X2, X3; X4 needs X1 online
    expect(r.out).toContain("X4: skipped. It needs X1 to still exist");
  });
  it("a post that is cut off the instant it starts is recorded as unknown BEFORE the request leaves (killed in the middle: the results file says 'in_flight')", async () => {
    fake.postQueue = ["hang"];
    const clean = { ...process.env } as Record<string, string | undefined>;
    for (const k of Object.keys(clean)) if (k.startsWith("M5_") || k === "NODE_ENV" || k === "SPECTRAVO_M5_DIR") delete clean[k];
    const child = spawn(process.execPath, [SCRIPT], { env: { ...clean, ...env } as NodeJS.ProcessEnv });
    let out = "", answered = 0;
    const rules = yesRules();
    child.stdout.on("data", (c) => {
      out += c;
      const last = out.slice(out.lastIndexOf("\n") + 1);
      const prompts = out.split("\n").filter((l) => l.startsWith("? ")).length;
      if (last.startsWith("? ") && prompts > answered) { answered = prompts; const hit = rules.find(([re]) => re.test(last))!; child.stdin.write(`${typeof hit[1] === "function" ? hit[1]() : hit[1]}\n`); }
    });
    const closed = new Promise((r) => child.on("close", r));
    const t0 = Date.now();
    while (tweetPosts().length < 1 && Date.now() - t0 < 20_000) await new Promise((r) => setTimeout(r, 25));
    child.kill();
    await closed;
    const j = results();
    expect(j.posts.find((p: { id: string }) => p.id === "X1").error.reason).toBe("in_flight");
    expect(j.obs.posts.X1.outcome).toBe("unknown");
  });

  it("end_time refused (XA-16): the polls go on without it and the table says REFUTED for that one only", async () => {
    fake.world.endTimeAccepted = false;
    const r = await session(yesRules());
    const t = tableOf(r.out);
    expect(t["XA-16"].status).toBe("REFUTED");
    expect(r.out).toContain("Going on without end_time (XA-16)");
    expect(fake.requests.some((q) => q.url.includes("/tweets?") && !q.url.includes("end_time"))).toBe(true);
    expect(t["XA-17"].status).toBe("CONFIRMED");
  });
  it("timeline lag (XA-17): lag of 4 reads is found at the 60 s read and the first appointment of 2 minutes is still fine; lag of 99 reads is REFUTED", async () => {
    fake.world.timelineLagReads = 3;
    let r = await session(yesRules());
    expect(tableOf(r.out)["XA-17"].status).toBe("CONFIRMED");
    expect(tableOf(r.out)["XA-17"].evidence).toContain("60 s read");
    fake.tweets.clear();
    fake.world.timelineLagReads = 99;
    writeTokenFile({ access_token: (tokens = fake.issueTokens()).accessToken, refresh_token: tokens.refreshToken });
    fs.rmSync(path.join(dir, "b0-results.json"), { force: true });
    r = await session(yesRules());
    expect(tableOf(r.out)["XA-17"].status).toBe("REFUTED");
    expect(tableOf(r.out)["XA-14"].status).toBe("NOT TESTED"); // X3 never showed, so there was nothing to compare
  });
  it("a bare domain billed as plain (XA-01) is REFUTED, from the number typed; the link is still CONFIRMED", async () => {
    fake.world.billBareDomainAsUrl = false;
    const r = await session(yesRules());
    const t = tableOf(r.out);
    expect(t["XA-01"].status).toBe("REFUTED");
    expect(t["XA-02"].status).toBe("CONFIRMED");
  });
  it("without typed numbers the credit balance before and after decides (XA-01); with neither it says NOT TESTED", async () => {
    fake.world.billBareDomainAsUrl = false;
    let r = await session(yesRules([[/dollars did/, ""]]));
    expect(tableOf(r.out)["XA-01"].status).toBe("REFUTED");
    expect(tableOf(r.out)["XA-01"].evidence).toContain("the credit balance before and after");
    expect(tableOf(r.out)["XA-18"].status).toBe("NOT TESTED");
    expect(tableOf(r.out)["XA-19"].status).toBe("NOT TESTED");
    fake.tweets.clear();
    writeTokenFile({ access_token: (tokens = fake.issueTokens()).accessToken, refresh_token: tokens.refreshToken });
    fs.rmSync(path.join(dir, "b0-results.json"), { force: true });
    fake.world.creditsShape = "top";
    r = await session(yesRules([[/dollars did/, ""]]));
    expect(tableOf(r.out)["XA-09"].status).toBe("CONFIRMED");
    expect(tableOf(r.out)["XA-09"].evidence).toContain("top level");
  });
  it("X accepting the duplicate (XA-12 refuted): the second post is online, offered for deletion, and XA-11 says NOT TESTED", async () => {
    fake.world.duplicateFilter = false;
    const r = await session(yesRules());
    const t = tableOf(r.out);
    expect(t["XA-12"].status).toBe("REFUTED");
    expect(t["XA-13"].status).toBe("NOT TESTED");
    expect(t["XA-11"].status).toBe("NOT TESTED");
    expect(deletes().length).toBe(4);
    expect(fake.tweets.size).toBe(0);
    expect(r.out).toContain("X ACCEPTED the identical text");
  });
  it("a refused post that IS billed (XA-11 refuted) and a duplicate 403 with no 'duplicate' in it (XA-13 refuted)", async () => {
    fake.world.refusedPostBills = true;
    fake.world.duplicateBodyNamesDuplicate = false;
    const r = await session(yesRules());
    const t = tableOf(r.out);
    expect(t["XA-11"].status).toBe("REFUTED");
    expect(t["XA-13"].status).toBe("REFUTED");
    // S-151 F13: a 403 whose words do not say "duplicate" does not CONFIRM the duplicate filter (it could be any refusal)
    expect(t["XA-12"].status).toBe("NOT TESTED");
    expect(t["XA-12"].evidence).toContain("may be another refusal");
  });
  it("S-151 F13: a 403 on X4 that is NOT a duplicate answer (an account limit) is never CONFIRMED as the duplicate filter; the session still deletes what is online", async () => {
    fake.postQueue = ["ok", "ok", "ok", { status: 403, body: { title: "Forbidden", type: "about:blank", status: 403, detail: "You are not permitted to perform this action." } }];
    const r = await session(yesRules());
    const t = tableOf(r.out);
    expect(t["XA-12"].status).toBe("NOT TESTED");
    expect(t["XA-13"].status).toBe("REFUTED");
    expect(tweetPosts().length).toBe(4);
    expect(deletes().length).toBe(3);
    expect(fake.tweets.size).toBe(0);
  });

  // ---- S-151 F4: a credit balance that has not caught up must never become a verdict ----------------------------------------------------------
  it("S-151 F4: the credits endpoint LAGS (keeps answering $5.00 while the fake really bills) and the person presses Enter at every Usage question: no false REFUTED/CONFIRMED, the verdicts that need a number say NOT TESTED", async () => {
    fake.world.creditsStaleUsd = 5;
    const r = await session(yesRules([[/dollars did/, ""]]));
    expect(fake.spentUsd("post")).toBeGreaterThan(0.4); // the harm case: the bare domain and the link really cost $0.200 each
    const t = tableOf(r.out);
    for (const id of ["XA-01", "XA-02", "XA-10", "XA-11"]) expect(t[id].status, `${id}: ${t[id].evidence}`).toBe("NOT TESTED");
    expect(t["XA-01"].evidence).toContain("may simply not have caught up");
    expect(r.out).toContain("X2: the credit balance moved by $0.000 (X's balance may not have caught up yet)");
    expect(r.out).not.toMatch(/XA-0[12] .*(REFUTED|CONFIRMED)/);
  });
  it("S-151 F4: the same lag but the person types the Usage page numbers: those decide (XA-01/02 confirmed at $0.200, XA-11 confirmed at $0 typed), the frozen balance decides nothing (XA-10 not tested)", async () => {
    fake.world.creditsStaleUsd = 5;
    const r = await session(yesRules());
    const t = tableOf(r.out);
    expect(t["XA-01"].status).toBe("CONFIRMED");
    expect(t["XA-01"].evidence).toContain("the Usage page number you typed");
    expect(t["XA-02"].status).toBe("CONFIRMED");
    expect(t["XA-11"].status).toBe("CONFIRMED");
    expect(t["XA-10"].status).toBe("NOT TESTED");
  });
  it("S-151 F4: the balance catches up halfway (late after X2, current by X3): X3's reading holds two bills ($0.400), which is neither price, so nothing is confirmed from it", async () => {
    fake.world.creditsStaleUsd = 5;
    let posts = 0;
    fake.hook = (_n, req) => { if (req.method === "POST" && req.url === "/2/tweets" && ++posts === 3) fake.world.creditsStaleUsd = null; return undefined; };
    const r = await session(yesRules([[/dollars did/, ""]]));
    const t = tableOf(r.out);
    expect(t["XA-01"].status).toBe("NOT TESTED");
    expect(t["XA-02"].status, t["XA-02"].evidence).toBe("NOT TESTED");
    expect(t["XA-02"].evidence).toContain("Type the Usage page change");
  });
  it("S-151 F4: a bare domain really billed at the plain price, with a lagging balance and no number typed, is NOT reported as 'not counted as a link' (the false REFUTED that would change the cost detector)", async () => {
    fake.world.creditsStaleUsd = 5;
    fake.world.billBareDomainAsUrl = false;
    const r = await session(yesRules([[/dollars did/, ""]]));
    expect(tableOf(r.out)["XA-01"].status).toBe("NOT TESTED");
  });
  it("a credits call that costs money (XA-10 refuted); a timeline that does not escape or rewrite is still equal (XA-14) and a start_time that is ignored is REFUTED (XA-15)", async () => {
    fake.world.creditsCallUsd = 0.005;
    fake.world.startTimeWorks = false;
    fake.world.timelineEscapesHtml = false;
    fake.world.timelineRewritesLinks = false;
    fake.addTweet("an old post by hand", { createdAtMs: Date.now() - 3 * 86_400_000 }); // older than 24 h: a working start_time would hide it
    const r = await session(yesRules());
    const t = tableOf(r.out);
    expect(t["XA-10"].status).toBe("REFUTED");
    expect(t["XA-14"].status).toBe("CONFIRMED");
    expect(t["XA-15"].status).toBe("REFUTED");
  });
  it("the scope field missing (XA-05) and no refresh token in the answer (XA-04) are REFUTED; the scope word write is read from the token file", async () => {
    fake.world.scopeInTokenResponse = false;
    fake.world.refreshGivesNewRefreshToken = false;
    writeTokenFile({ scope: null, scope_field_present: false });
    const r = await session(yesRules());
    expect(tableOf(r.out)["XA-05"].status).toBe("REFUTED");
    expect(tableOf(r.out)["XA-04"].status).toBe("REFUTED");
  });
  it("a token with no tweet.write is refused before anything is sent", async () => {
    writeTokenFile({ scope: "tweet.read users.read offline.access", scope_field_present: true });
    const r = await session(yesRules());
    expect(r.code).toBe(1);
    expect(r.err).toContain("does not have the tweet.write permission");
    expect(fake.requests.length).toBe(0);
  });

  it("the refresh: new tokens are SAVED to the token file before anything else; the old refresh token is tried once, LAST, after the last post and the last delete (XA-03)", async () => {
    const r = await session(yesRules([[/revoke the token at X/i, "n"]]));
    expect(tableOf(r.out)["XA-03"].status).toBe("CONFIRMED");
    const saved = JSON.parse(fs.readFileSync(tokenFile(), "utf8"));
    expect(saved.refresh_token).not.toBe(tokens.refreshToken);
    expect(saved.access_token).not.toBe(tokens.accessToken);
    expect(saved.scope_field_present).toBe(true); // other fields kept
    expect(fs.readdirSync(dir).filter((n) => n.includes("tmp"))).toEqual([]);
    const tokenCalls = fake.requests.map((q, i) => ({ q, i })).filter((x) => x.q.url === "/2/oauth2/token");
    expect(tokenCalls.length).toBe(2);
    const lastPost = Math.max(...fake.requests.map((q, i) => ({ q, i })).filter((x) => x.q.method === "POST" && x.q.url === "/2/tweets").map((x) => x.i));
    const lastDelete = Math.max(...fake.requests.map((q, i) => ({ q, i })).filter((x) => x.q.method === "DELETE").map((x) => x.i));
    expect(tokenCalls[1].i).toBeGreaterThan(Math.max(lastPost, lastDelete));
    expect(new URLSearchParams(tokenCalls[1].q.body).get("refresh_token")).toBe(tokens.refreshToken); // the OLD one
    noSecretIn(r, [saved.access_token, saved.refresh_token]);
    expect(r.out).toContain("Not revoked. The token file is still at");
  });
  it("an old refresh token that still works (XA-03 refuted) saves the newest tokens, so the file never holds a dead one", async () => {
    fake.world.refreshSingleUse = false;
    const r = await session(yesRules([[/revoke the token at X/i, "n"]]));
    expect(tableOf(r.out)["XA-03"].status).toBe("REFUTED");
    const saved = JSON.parse(fs.readFileSync(tokenFile(), "utf8"));
    const form = (n: number) => new URLSearchParams(fake.requests.filter((q) => q.url === "/2/oauth2/token")[n].body);
    expect(fake.requests.filter((q) => q.url === "/2/oauth2/token").length).toBe(2);
    expect(saved.refresh_token).not.toBe(form(0).get("refresh_token"));
    // the file's refresh token is the one the SECOND answer gave: it is accepted by a third refresh
    const third = await fetch(`${fake.url}/2/oauth2/token`, { method: "POST", headers: { authorization: `Basic ${Buffer.from(`${fake.clientId}:${fake.clientSecret}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: saved.refresh_token }) });
    expect(third.status).toBe(200);
  });
  it("an expired access token is refreshed first (with a y); without the client secret in the terminal it stops and says what to do", async () => {
    writeTokenFile({ saved_at: new Date(Date.now() - 3 * 3_600_000).toISOString() });
    fake.expireAccessToken(tokens.accessToken);
    const r = await session(yesRules([[/revoke the token at X/i, "n"]]));
    expect(r.out).toContain("The saved access token has expired");
    expect(fake.requests[0].url).toBe("/2/oauth2/token");
    expect(tweetPosts().length).toBe(4);
    writeTokenFile({ saved_at: new Date(Date.now() - 3 * 3_600_000).toISOString() });
    fs.rmSync(path.join(dir, "b0-results.json"), { force: true });
    const r2 = await session(yesRules(), { M5_CLIENT_SECRET: undefined });
    expect(r2.out).toContain("STOPPED: the access token has expired and could not be refreshed");
  });

  it("the spend cap: the ceilings add up, and a call that would pass the cap is not made; the post that was already sent is offered for deletion", async () => {
    const r = await session(yesRules(), { M5_TEST_CAP_USD: "0.10" });
    expect(r.out).toContain("STOPPED: spend cap.");
    expect(tweetPosts().length).toBe(1); // X1 fits, X2 (ceiling $0.200) does not
    expect(deletes().length).toBe(1);
    expect(results().spend.ceiling_sum_usd).toBeLessThanOrEqual(0.1);
    expect(r.out).toContain("the session stopped, but these posts are still online");
  });
  it("the ceilings of a normal full run stay under $0.55 (the design's own table: about $0.548)", async () => {
    await session(yesRules());
    const sum = results().spend.ceiling_sum_usd as number;
    expect(sum).toBeGreaterThan(0.5);
    expect(sum).toBeLessThanOrEqual(0.55);
  });
  it("the post limit counts across runs and a step sent by an earlier run is not sent again; an earlier results file is kept whole", async () => {
    await session(yesRules([[/send\?.*\((X2|X3|X4)\)/, "n"], [/delete this post\?/, "n"], [/revoke the token at X/i, "n"]]));
    expect(tweetPosts().length).toBe(1);
    const first = results();
    writeTokenFile({ access_token: fake.issueTokens().accessToken }); // the first run refreshed: give the second a token the fake knows
    const r = await session(yesRules([[/delete this post\?/, "n"], [/revoke the token at X/i, "n"], [/refresh the token now/, "n"], [/try the old refresh/, "n"]]));
    expect(r.out).toContain("EARLIER RUN(S) FOUND");
    expect(r.out).toContain("X1: sent by an earlier run: NOT sent again.");
    const texts = tweetPosts().map((p) => (JSON.parse(p.body) as { text: string }).text);
    expect(texts.filter((t) => t.includes("X1")).length).toBe(2); // X1 once, X4's copy once
    expect(results().earlier_runs.length).toBe(1);
    expect(results().spend.carried_usd).toBeCloseTo(first.spend.ceiling_sum_usd, 6); // the first run's ceilings count toward the same $0.55
    const own = (results().spend.calls as Array<{ ceiling_usd: number }>).reduce((n, c) => n + c.ceiling_usd, 0);
    expect(results().spend.ceiling_sum_usd).toBeCloseTo(first.spend.ceiling_sum_usd + own, 6); // the second run adds to them, it does not start from zero
    expect(results().earlier_runs[0].posts.length).toBe(first.posts.length);
  });
  it("a results file that is not ours (or is damaged) is never overwritten and nothing is sent", async () => {
    fs.writeFileSync(path.join(dir, "b0-results.json"), "{ not json");
    const r = await session(yesRules());
    expect(r.code).toBe(1);
    expect(r.err).toContain("never overwritten");
    expect(fake.requests.length).toBe(0);
    expect(fs.readFileSync(path.join(dir, "b0-results.json"), "utf8")).toBe("{ not json");
  });

  it("refuses piped input outside the test mode and touches nothing; refuses a test base that is not a loopback fake", async () => {
    const r = await session([], {}, { noTestEnv: true });
    expect(r.code).toBe(1);
    expect(r.err).toContain("must be started by you in a terminal");
    expect(fake.requests.length).toBe(0);
    const r2 = await session([], { M5_TEST_BASE: "http://example.com" });
    expect(r2.code).toBe(1);
    expect(r2.err).toContain("must be http://127.0.0.1");
    const r3 = await session([], { M5_TEST_BASE: "https://api.x.com" });
    expect(r3.code).toBe(1);
  });
  it("takes no arguments (nothing secret can arrive on the command line)", async () => {
    const out = await new Promise<{ err: string; code: number | null }>((resolve) => {
      const c = spawn(process.execPath, [SCRIPT, "--secret=abc"], { env: { ...process.env, SPECTRAVO_M5_DIR: dir } });
      let err = "";
      c.stderr.on("data", (d) => (err += d));
      c.on("close", (code) => resolve({ err, code }));
    });
    expect(out.code).toBe(1);
    expect(out.err).toContain("no arguments");
  });
  it("says 'go' is needed: anything else sends nothing; the app-ownership question has to be a y (design A2: reads cost 5x otherwise)", async () => {
    let r = await session([[/Type go/, "no"]]);
    expect(r.out).toContain("Not started: you did not type go.");
    expect(fake.requests.length).toBe(0);
    r = await session([[/Type go/, "go"], [/developer app/, "n"]]);
    expect(r.out).toContain("reading costs 5 times more");
    expect(fake.requests.length).toBe(0);
  });
  it("a hostile answer that repeats the token never reaches the screen or the files", async () => {
    fake.postQueue = [{ status: 400, body: { title: "bad", detail: `echo ${tokens.accessToken} and ${fake.clientSecret}` } }];
    const r = await session(yesRules());
    expect(r.out).toContain("[hidden]");
    noSecretIn(r, [tokens.accessToken]);
  });
  it("the response SHAPES are saved (names and types), never values: no tweet text, no id, no handle", async () => {
    await session(yesRules());
    const text = fs.readFileSync(path.join(dir, "b0-results.json"), "utf8");
    expect(text).not.toContain("fake_poster");
    expect(text).not.toContain(fake.account.id);
    const post = results().calls.find((c: { label: string }) => c.label === "post X1");
    expect(post.shape).toEqual({ data: { id: "digits(19)", text: "string" } });
    expect(results().calls.find((c: { label: string }) => c.label === "users/me").path).toBe("/2/users/me");
  });
  // ---- S-151 F7 / F8: safety rules that held in the code but that no test would have noticed breaking -----------------------------------------
  const freshTokens = () => { tokens = fake.issueTokens(); writeTokenFile({ access_token: tokens.accessToken, refresh_token: tokens.refreshToken }); };
  const textsPosted = () => tweetPosts().map((p) => (JSON.parse(p.body) as { text: string }).text);
  const X1_TEXT = "Spectravo test X1, please ignore.";
  /** Start the script, answer from the rules, and kill it the moment the first POST /2/tweets has reached the fake (a closed window, a crash). */
  async function killAfterFirstPost(rules: Rule[]): Promise<void> {
    const clean = { ...process.env } as Record<string, string | undefined>;
    for (const k of Object.keys(clean)) if (k.startsWith("M5_") || k === "NODE_ENV" || k === "SPECTRAVO_M5_DIR") delete clean[k];
    const child = spawn(process.execPath, [SCRIPT], { env: { ...clean, ...env } as NodeJS.ProcessEnv });
    let out = "", answered = 0;
    child.stdout.on("data", (c) => {
      out += c;
      const last = out.slice(out.lastIndexOf("\n") + 1);
      const prompts = out.split("\n").filter((l) => l.startsWith("? ")).length;
      if (last.startsWith("? ") && prompts > answered) {
        answered = prompts;
        const hit = rules.find(([re]) => re.test(last));
        child.stdin.write(`${hit ? (typeof hit[1] === "function" ? hit[1]() : hit[1]) : "n"}\n`);
      }
    });
    const closed = new Promise((r) => child.on("close", r));
    const t0 = Date.now();
    while (tweetPosts().length < 1 && Date.now() - t0 < 20_000) await new Promise((r) => setTimeout(r, 25));
    child.kill();
    await closed;
  }

  it("S-151 F7: a lost answer is never re-sent by a LATER run, with FakeX's duplicate filter OFF (so only the runner's own rule can stop a second X1): answer lost after storing / connection dropped / process killed in flight", async () => {
    fake.world.duplicateFilter = false; // XA-12 is UNKNOWN: the fake must not be what saves us
    for (const how of ["store-then-500", "store-then-drop", "store-then-hang (killed in flight)"]) {
      fake.requests.length = 0;
      fake.tweets.clear();
      fs.rmSync(path.join(dir, "b0-results.json"), { force: true });
      freshTokens();
      if (how.startsWith("store-then-hang")) {
        fake.postQueue = ["store-then-hang"];
        await killAfterFirstPost(yesRules([[/revoke the token at X/i, "n"]]));
      } else {
        fake.postQueue = [how as "store-then-500" | "store-then-drop"];
        await session(yesRules([[/go on with the next step/, "n"], [/revoke the token at X/i, "n"]])); // run 1 stops after X1: its outcome is unknown
      }
      expect(textsPosted().filter((t) => t === X1_TEXT).length, how + ": run 1").toBe(1);
      freshTokens();
      const r2 = await session(yesRules([[/revoke the token at X/i, "n"]])); // run 2: y to everything
      expect(r2.out, how).toContain("X1: sent by an earlier run: NOT sent again.");
      expect(textsPosted().filter((t) => t === X1_TEXT).length, how + ": run 1 + run 2").toBe(1);
      expect(results().earlier_runs.length, how).toBe(1);
    }
  });

  it("S-151 F8 (404 on DELETE): a 404 does not prove the post is gone: the posts stay on the still-online list and the screen does NOT say 'None. Every post that was sent has been deleted.' (the S-111 lesson)", async () => {
    fake.hook = (_n, req) => (req.method === "DELETE" ? { status: 404, body: { title: "Not Found Error", status: 404, detail: "Could not find tweet" } } : undefined);
    const r = await session(yesRules());
    expect(deletes().length).toBe(3);
    expect(fake.tweets.size).toBe(3); // they really are still there
    expect(r.out).not.toContain("None. Every post that was sent has been deleted.");
    expect(r.out).toContain("UNKNOWN: X answered 404 to the delete. That does NOT prove the post is gone.");
    expect(r.out).toContain("(the delete answered 404: NOT proven gone, look by hand)");
    expect(results().still_online.length).toBe(3);
    expect(results().posts.filter((p: { online: boolean; delete: { note?: string } }) => p.online && p.delete.note === "not_found_unproven").length).toBe(3);
  });

  it("S-151 F8 (token folder inside the repo): refused before anything is read or sent, and nothing is written into the repo", async () => {
    const inRepo = fs.mkdtempSync(path.join(REPO, "node_modules", ".m5-x-live-inrepo-"));
    try {
      expect(isInside(REPO, inRepo)).toBe(true);
      fs.copyFileSync(tokenFile(), path.join(inRepo, "x.json")); // a perfectly good token file, so that only the folder rule can stop the run
      const r = await session(yesRules(), { SPECTRAVO_M5_DIR: inRepo });
      expect(r.code).toBe(1);
      expect(r.err).toContain("the token folder is inside the repo");
      expect(fake.requests.length).toBe(0);
      expect(tweetPosts().length).toBe(0);
      expect(fs.readdirSync(inRepo)).toEqual(["x.json"]); // no results file, no summary
    } finally { fs.rmSync(inRepo, { recursive: true, force: true }); }
  });

  it("S-151 F8 (post limit across runs): six starts, each answered 429 on X1 (a refused step may be tried again): exactly 4 POSTs reach X in all, then 'LIMIT' and no more", async () => {
    const outs: string[] = [];
    for (let i = 1; i <= 6; i++) {
      fake.postQueue = [{ status: 429, body: { title: "Too Many Requests", detail: "synthetic" } }];
      freshTokens();
      const r = await session(yesRules([[/refresh the token now/, "n"], [/revoke the token at X/i, "n"]]));
      outs.push(r.out);
    }
    expect(tweetPosts().length).toBe(4);
    expect(outs[3]).toContain("STOPPED: X says too many requests"); // the 4th attempt was still sent
    expect(outs[4]).toContain("LIMIT: the earlier run(s) already used all 4 posts.");
    expect(outs[5]).toContain("LIMIT: the earlier run(s) already used all 4 posts.");
    expect(results().earlier_runs.length).toBe(5);
  });

  it("S-152 (the limit inside one run): three starts refused with 429, then a good one: its X1 is the 4th POST in all, and X2, X3 and X4 are NOT sent (the limit counts attempts of earlier runs inside this run too)", async () => {
    for (let i = 1; i <= 3; i++) {
      fake.postQueue = [{ status: 429, body: { title: "Too Many Requests", detail: "synthetic" } }];
      freshTokens();
      await session(yesRules([[/refresh the token now/, "n"], [/revoke the token at X/i, "n"]]));
    }
    expect(tweetPosts().length).toBe(3);
    freshTokens();
    const r = await session(yesRules([[/refresh the token now/, "n"], [/revoke the token at X/i, "n"], [/delete this post\?/, "y"]]));
    expect(tweetPosts().length).toBe(4); // X1 only
    expect(r.out).toContain("LIMIT: 4 posts have been sent already. X2 is NOT sent.");
    expect(r.out).toContain("LIMIT: 4 posts have been sent already. X3 is NOT sent.");
    expect(textsPosted().at(-1)).toBe(X1_TEXT);
  });

  for (const status of [401, 402, 403, 429]) {
    it("S-151 F8 (" + status + " on DELETE): the session stops at once: the failed delete is the LAST request; the other posts stay on the still-online list", async () => {
      fake.hook = (_n, req) => (req.method === "DELETE" ? { status, body: { title: "synthetic", detail: "synthetic " + status } } : undefined);
      const r = await session(yesRules([[/revoke the token at X/i, "n"]]));
      expect(r.code).toBe(2);
      expect(deletes().length).toBe(1);
      expect(fake.requests.at(-1)!.method).toBe("DELETE");
      expect(r.out).toContain("STOPPED:");
      expect(results().still_online.length).toBe(3);
    });
  }

  it("S-151 F8 (an n at X1): without X1 nothing else is sent (X1 is the base of the other checks), however many y follow", async () => {
    const r = await session(yesRules([[/send\?.*\(X1\)/, "n"]]));
    expect(tweetPosts().length).toBe(0);
    expect(r.out).toContain("X1 is the base of every other check, so without it nothing else is sent.");
    expect(r.out).not.toContain("(X2)");
  });

  it("S-151 F8 (the gap between posts): consecutive POSTs are at least the gap apart (the test sets 900 ms; the real run uses 5 s)", async () => {
    await session(yesRules([[/revoke the token at X/i, "n"]]), { M5_TEST_GAP_MS: "900" });
    const at = tweetPosts().map((p) => p.at);
    expect(at.length).toBe(4);
    // S-190: the times are when the FAKE saw each request, not when the script sent it. The script waits its full gap before sending
    // (scripts/m5-x-live.mjs), but the first request pays for opening the connection and the next ones do not, so on a busy machine
    // two arrivals can be ~100 ms closer than 900 (CI measured 795 once, passed on the rerun). 700 keeps what this proves: the script
    // waits (without the wait the gaps are tens of ms, with half the wait 450).
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1], "gap before post " + (i + 1)).toBeGreaterThanOrEqual(700);
  });

  it("the world switches are the only difference: the same script run against a FakeX with every assumption wrong reports them as REFUTED or NOT TESTED, never as CONFIRMED", async () => {
    const wrong: Partial<World> = { scopeInTokenResponse: false, refreshSingleUse: false, creditsCallUsd: 0.005, billBareDomainAsUrl: false, billHttpsLinkAsUrl: false, duplicateFilter: false, timelineLagReads: 99, endTimeAccepted: false, ownedReadUsdPerPost: 0.005, deleteUsd: 0.005 };
    Object.assign(fake.world, wrong);
    writeTokenFile({ scope: null, scope_field_present: false, redirect_host: "localhost" });
    const r = await session(yesRules());
    const t = tableOf(r.out);
    const confirmed = Object.entries(t).filter(([, v]) => v.status === "CONFIRMED").map(([id]) => id);
    // what may still be confirmed even in the wrong world: shapes and the numbers that are the same in both worlds
    expect(confirmed.sort()).toEqual(["XA-04", "XA-07", "XA-08", "XA-09", "XA-20", "XA-21"].sort());
    for (const id of ["XA-01", "XA-02", "XA-03", "XA-05", "XA-10", "XA-12", "XA-16", "XA-17", "XA-18"]) expect(t[id].status, id).toBe("REFUTED");
  });
});
