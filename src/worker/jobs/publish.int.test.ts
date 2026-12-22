import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { FakeBluesky } from "@/test-support/fake-bluesky";
import { DUE_BACKLOG_BUDGET } from "@/test-support/queue-backlog-budget";

// Integration test: the whole pipeline against a REAL Postgres (TEST_DATABASE_URL, already
// migrated) and a fake Bluesky over real HTTP:
//   postNow (post + variant + job in ONE transaction) -> worker claim -> attempt row
//   committed -> Bluesky call -> outcome -> status, plus the unknown-resolution rules.
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
const url = process.env.TEST_DATABASE_URL;

// Lets one test make the enqueue step fail, to prove the post + variant roll back with it.
vi.mock("@/lib/queue", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/queue")>();
  return {
    ...real,
    sendInTransaction: ((...args: Parameters<typeof real.sendInTransaction>) =>
      (globalThis as { __failEnqueue?: boolean }).__failEnqueue
        ? Promise.reject(new Error("queue down"))
        : real.sendInTransaction(...args)) as typeof real.sendInTransaction,
  };
});

describe.skipIf(!url)("publish pipeline (Postgres + fake Bluesky)", () => {
  const fake = new FakeBluesky();
  const logged: string[] = [];
  let workspaceId: string;
  let userId: string;
  let connectionId: string;

  // loaded after env is set (they read DATABASE_URL / ENCRYPTION_KEY lazily, but be safe)
  let mod: {
    pool: import("pg").Pool;
    postNow: (input: { workspaceId: string; userId: string; connectionId?: string; clientRequestId: string; text: string }) => ReturnType<typeof import("@/lib/compose").composeAndMove>;
    publishVariant: typeof import("./publish").publishVariant;
    resolve: typeof import("./resolve-unknown").resolveUnknownAttempts;
    handlePublish: typeof import("./publish").handlePublish;
    queue: typeof import("@/lib/queue");
    conns: typeof import("@/lib/connections");
    resolveConsts: typeof import("./resolve-unknown");
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    await fake.start();
    process.env.BLUESKY_SERVICE_URL = fake.url;
    for (const m of ["log", "error", "warn", "info"] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
    }
    const { getPool } = await import("@/lib/db");
    const { composeAndMove } = await import("@/lib/compose");
    const resolveConsts = await import("./resolve-unknown");
    mod = {
      pool: getPool(),
      // "Post now" as the home-page form does it: autosave the text as a draft, then the one function moves it.
      postNow: (i) => composeAndMove({ workspaceId: i.workspaceId, userId: i.userId, clientRequestId: i.clientRequestId, text: i.text, at: { kind: "now" } }),
      publishVariant: (await import("./publish")).publishVariant,
      handlePublish: (await import("./publish")).handlePublish,
      resolve: resolveConsts.resolveUnknownAttempts,
      queue: await import("@/lib/queue"),
      conns: await import("@/lib/connections"),
      resolveConsts,
    };
    const ws = await mod.pool.query("insert into workspaces (name) values ('m2 test') returning id");
    workspaceId = ws.rows[0].id;
    const u = await mod.pool.query(
      "insert into users (workspace_id, email) values ($1, $2) returning id",
      [workspaceId, `m2-${randomUUID()}@example.test`],
    );
    userId = u.rows[0].id;
    const login = await (await import("@/providers")).getProvider("bluesky")!.validate({
      identifier: fake.handle,
      secret: fake.appPassword,
    });
    if (!login.ok) throw new Error("fake login failed");
    connectionId = await mod.conns.saveConnection({ workspaceId, userId, platform: "bluesky", credentials: login.credentials });
  }, 60_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    await mod?.pool.query("delete from workspaces where id = $1", [workspaceId]);
    await fake.stop();
    const { getQueueSender } = mod.queue;
    await (await getQueueSender()).stop({ graceful: true });
    await mod.pool.end();
  }, 60_000);

  async function newPost(text = "hello from the test") {
    const r = await mod.postNow({ workspaceId, userId, connectionId, clientRequestId: randomUUID(), text });
    if (!r.ok) throw new Error(r.message);
    return { postId: r.postId, variantId: r.variantId };
  }
  const variant = async (id: string) =>
    (await mod.pool.query("select status, external_url, external_post_id from post_variants where id = $1", [id])).rows[0];
  const attempts = async (id: string) =>
    (await mod.pool.query("select * from publish_attempts where post_variant_id = $1 order by attempt_number", [id])).rows;
  const jobsFor = async (variantId: string) =>
    Number(
      (await mod.pool.query("select count(*)::int as n from pgboss.job where name = $1 and data->>'variantId' = $2", [
        mod.queue.PUBLISH_QUEUE,
        variantId,
      ])).rows[0].n,
    );

  it("Post now creates post + variant + exactly one queued job, together", async () => {
    const { variantId } = await newPost();
    expect((await variant(variantId)).status).toBe("scheduled");
    expect(await jobsFor(variantId)).toBe(1);
  });

  it("double submit (same client_request_id) makes ONE post, ONE variant, ONE job", async () => {
    const id = randomUUID();
    const a = await mod.postNow({ workspaceId, userId, connectionId, clientRequestId: id, text: "double click" });
    const b = await mod.postNow({ workspaceId, userId, connectionId, clientRequestId: id, text: "double click" });
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) {
      expect(b.postId).toBe(a.postId);
      expect(a.duplicate).toBe(false);
      expect(b.duplicate).toBe(true);
      const v = await mod.pool.query("select id from post_variants where post_id = $1 and status = 'scheduled'", [a.postId]);
      expect(v.rowCount).toBe(1); // ONE scheduled tab (the other three are copy-only drafts)
      expect(b.variantId).toBe(a.variantId);
      expect(await jobsFor(v.rows[0].id)).toBe(1);
    }
  });

  it("a failure while enqueueing rolls back the MOVE (nothing scheduled, no job); the autosaved draft stays", async () => {
    const count = async (t: string, extra = "") =>
      Number((await mod.pool.query(`select count(*)::int n from ${t} where workspace_id = $1 ${extra}`, [workspaceId])).rows[0].n);
    const [scheduled0, jobs0] = [await count("post_variants", "and status <> 'draft'"), Number((await mod.pool.query("select count(*)::int n from pgboss.job where name = $1", [mod.queue.PUBLISH_QUEUE])).rows[0].n)];
    const clientRequestId = randomUUID();
    (globalThis as { __failEnqueue?: boolean }).__failEnqueue = true;
    try {
      await expect(
        mod.postNow({ workspaceId, userId, connectionId, clientRequestId, text: "queue is down" }),
      ).rejects.toThrow("queue down");
    } finally {
      (globalThis as { __failEnqueue?: boolean }).__failEnqueue = false;
    }
    expect(await count("post_variants", "and status <> 'draft'")).toBe(scheduled0);
    expect(Number((await mod.pool.query("select count(*)::int n from pgboss.job where name = $1", [mod.queue.PUBLISH_QUEUE])).rows[0].n)).toBe(jobs0);
    // the text itself was saved as a draft (that is what autosave is for): all its tabs are still drafts
    const tabs = await mod.pool.query(
      "select v.status from post_variants v join posts p on p.id = v.post_id and p.workspace_id = v.workspace_id where p.workspace_id = $1 and p.client_request_id = $2",
      [workspaceId, clientRequestId],
    );
    expect(tabs.rows.map((r) => r.status)).toEqual(["draft", "draft", "draft", "draft"]);
  });

  it("happy path: claim -> attempt committed with the chosen key -> live, with a real link", async () => {
    const { variantId } = await newPost("a normal post");
    expect(await mod.publishVariant(variantId)).toBe("claimed-and-finished");
    const v = await variant(variantId);
    const [a, ...rest] = await attempts(variantId);
    expect(rest).toHaveLength(0);
    expect(v.status).toBe("published");
    expect(a.status).toBe("succeeded");
    expect(a.idempotency_key).toBe(`${variantId}:1`);
    // the key we saved BEFORE the call is the key Bluesky stored the post under
    expect(fake.records.get(a.platform_key)).toBe("a normal post");
    expect(a.external_post_id).toBe(`at://${fake.did}/app.bsky.feed.post/${a.platform_key}`);
    expect(v.external_url).toBe(`https://bsky.app/profile/${fake.handle}/post/${a.platform_key}`);
  });

  it("S4b: a post with a link, a #tag, an @mention, an emoji and Japanese goes out WITH facets through the whole pipeline; the stored text is untouched", async () => {
    fake.handles.set("alice.bsky.social", "did:plc:alice0000000000000000000");
    const text = "🚀 日本語 (docs: https://example.com/docs) #build with @alice.bsky.social";
    const { variantId } = await newPost(text);
    expect(await mod.publishVariant(variantId)).toBe("claimed-and-finished");
    const [a] = await attempts(variantId);
    const rec = fake.recordObjects.get(a.platform_key) as { text: string; facets: Array<{ index: { byteStart: number; byteEnd: number }; features: Array<Record<string, string>> }> };
    expect(rec.text).toBe(text);
    const bytes = Buffer.from(text, "utf8");
    expect(rec.facets.map((f) => bytes.subarray(f.index.byteStart, f.index.byteEnd).toString("utf8"))).toEqual(["https://example.com/docs", "#build", "@alice.bsky.social"]);
    expect(rec.facets[2].features[0].did).toBe("did:plc:alice0000000000000000000");
    // the body in OUR database is the text as written; only the record sent to Bluesky carries the extra
    expect((await mod.pool.query("select body from post_variants where id = $1", [variantId])).rows[0].body).toBe(text);
  });

  it("the same job delivered twice, at the same moment, posts ONCE", async () => {
    const { variantId } = await newPost("delivered twice");
    const before = fake.count("/xrpc/com.atproto.repo.createRecord");
    const [r1, r2] = await Promise.all([mod.publishVariant(variantId), mod.publishVariant(variantId)]);
    expect([r1, r2].sort()).toEqual(["claimed-and-finished", "skipped"]);
    expect(fake.count("/xrpc/com.atproto.repo.createRecord") - before).toBe(1);
    expect(await attempts(variantId)).toHaveLength(1);
    // and a late redelivery after it finished also does nothing
    expect(await mod.publishVariant(variantId)).toBe("skipped");
    expect(fake.count("/xrpc/com.atproto.repo.createRecord") - before).toBe(1);
  });

  it("the attempt row is committed BEFORE the platform is called (seen from a second connection, mid-call)", async () => {
    const { variantId } = await newPost("evidence first");
    fake.createRecordDelayMs = 600; // Bluesky answers slowly, so we can look at the database meanwhile
    let mid: { status: string; platform_key: string; variantStatus: string; sentKey: string } | null = null;
    const watcher = (async () => {
      for (let i = 0; i < 200 && !mid; i++) {
        const req = fake.requests.find((r) => JSON.stringify(r.body ?? "").includes("evidence first"));
        if (req) {
          const a = (await attempts(variantId))[0];
          mid = {
            status: a?.status,
            platform_key: a?.platform_key,
            variantStatus: (await variant(variantId)).status,
            sentKey: (req.body as { rkey: string }).rkey,
          };
        }
        await new Promise((r) => setTimeout(r, 10));
      }
    })();
    try {
      await Promise.all([mod.publishVariant(variantId), watcher]);
    } finally {
      fake.createRecordDelayMs = 0;
    }
    expect(mid).not.toBeNull();
    // While the request was still in flight the database ALREADY said: attempt 'started', variant 'publishing',
    // and the key saved in the attempt row is the key that was sent.
    expect(mid).toMatchObject({ status: "started", variantStatus: "publishing" });
    expect((mid as unknown as { platform_key: string; sentKey: string }).platform_key).toBe(
      (mid as unknown as { sentKey: string }).sentKey,
    );
    expect((await attempts(variantId))[0].status).toBe("succeeded");
  });

  it("400 from Bluesky -> failed, plain reason, nothing posted", async () => {
    const { variantId } = await newPost("will be refused");
    fake.createRecordBehavior = { status: 400, body: { error: "InvalidRequest", message: "Invalid record" } };
    await mod.publishVariant(variantId);
    fake.createRecordBehavior = "ok";
    const [a] = await attempts(variantId);
    expect((await variant(variantId)).status).toBe("failed");
    expect(a.status).toBe("failed");
    expect(a.error_message).toMatch(/Nothing was posted/);
    expect(fake.records.has(a.platform_key)).toBe(false);
  });

  it("THE double-post trap: Bluesky saved the post but answered 500 -> 'unknown', not 'failed'; the resolver then finds it and links it", async () => {
    const { variantId } = await newPost("saved but 500");
    fake.createRecordBehavior = "store-then-500";
    await mod.publishVariant(variantId);
    fake.createRecordBehavior = "ok";
    let [a] = await attempts(variantId);
    expect(a.status).toBe("unknown");
    expect((await variant(variantId)).status).toBe("publishing"); // NOT failed
    expect(fake.records.has(a.platform_key)).toBe(true); // it really is live

    // a second publish attempt for the same variant must not start while unknown
    expect(await mod.publishVariant(variantId)).toBe("skipped");

    const summary = await mod.resolve();
    expect(summary.succeeded).toBeGreaterThanOrEqual(1);
    [a] = await attempts(variantId);
    const v = await variant(variantId);
    expect(a.status).toBe("succeeded");
    expect(v.status).toBe("published");
    expect(v.external_url).toBe(`https://bsky.app/profile/${fake.handle}/post/${a.platform_key}`);
    expect(await attempts(variantId)).toHaveLength(1); // still one attempt: no second post was ever sent
    expect(fake.records.size).toBeGreaterThan(0);
  });

  it("connection broke after Bluesky saved it -> unknown -> resolver finds it", async () => {
    const { variantId } = await newPost("saved but dropped");
    fake.createRecordBehavior = "store-then-drop";
    await mod.publishVariant(variantId);
    fake.createRecordBehavior = "ok";
    expect((await attempts(variantId))[0].status).toBe("unknown");
    await mod.resolve();
    expect((await variant(variantId)).status).toBe("published");
  });

  it("not found too early is NOT proof: stays unknown until the grace period passes, then failed (safe to retry)", async () => {
    const { variantId } = await newPost("never arrived");
    fake.createRecordBehavior = "drop"; // nothing saved
    await mod.publishVariant(variantId);
    fake.createRecordBehavior = "ok";
    expect((await attempts(variantId))[0].status).toBe("unknown");

    await mod.resolve(); // right away: Bluesky says "no such record", but we only just asked
    expect((await attempts(variantId))[0].status).toBe("unknown");
    expect((await variant(variantId)).status).toBe("publishing");

    const later = mod.resolveConsts.NOT_FOUND_GRACE_MS + 1000;
    await mod.resolve(undefined, later);
    const [a] = await attempts(variantId);
    expect(a.status).toBe("failed");
    expect(a.error_code).toBe("not_found_after_unknown");
    // M3: the platform PROVED it is not there, so the variant is not dead: a retry is scheduled
    // (the variant's own `scheduled_at` is untouched; `retry_at` says when). It is NOT re-sent now.
    const v = (await mod.pool.query("select status, retry_at, scheduled_at from post_variants where id = $1", [variantId])).rows[0];
    expect(v.status).toBe("scheduled");
    expect(v.retry_at).not.toBeNull();
    expect(await attempts(variantId)).toHaveLength(1);
  });

  it("worker died mid-publish (attempt stuck in 'started'): resolver makes it unknown, then resolves it exactly", async () => {
    const { variantId } = await newPost("worker crashed");
    // simulate: claim + attempt committed + the post really went out, then the process was killed
    const key = "3kzzzzzzzzzza";
    await mod.pool.query("update post_variants set status = 'publishing' where id = $1", [variantId]);
    await mod.pool.query(
      `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, platform_key, started_at)
       values ($1, $2, 1, $3, 'started', $4, now() - interval '10 minutes')`,
      [workspaceId, variantId, `${variantId}:1`, key],
    );
    fake.records.set(key, "worker crashed");
    const summary = await mod.resolve();
    expect(summary.markedUnknown).toBeGreaterThanOrEqual(1);
    const [a] = await attempts(variantId);
    expect(a.status).toBe("succeeded");
    expect((await variant(variantId)).status).toBe("published");
  });

  it("expired access token: renewed, the NEW tokens are saved encrypted, post goes out with the same key", async () => {
    const before = (await mod.pool.query("select access_token_enc, refresh_token_enc from connections where id = $1", [connectionId])).rows[0];
    const creds = mod.conns.credentialsFromRow(
      (await mod.pool.query("select * from connections where id = $1", [connectionId])).rows[0],
    );
    fake.expiredAccess.add(creds.accessToken);
    const { variantId } = await newPost("renewed login");
    await mod.publishVariant(variantId);
    expect((await variant(variantId)).status).toBe("published");
    const after = (await mod.pool.query("select * from connections where id = $1", [connectionId])).rows[0];
    expect(after.access_token_enc).not.toBe(before.access_token_enc);
    expect(after.refresh_token_enc).not.toBe(before.refresh_token_enc);
    const now = mod.conns.credentialsFromRow(after);
    expect(now.accessToken).not.toBe(creds.accessToken);
    // never plaintext in the database
    for (const t of fake.issued) {
      expect(after.access_token_enc).not.toContain(t);
      expect(after.refresh_token_enc).not.toContain(t);
    }
  });

  it("the encrypted token will not decrypt when moved into the other column or another row", async () => {
    const row = (await mod.pool.query("select * from connections where id = $1", [connectionId])).rows[0];
    // sanity: the untouched row decrypts, so the two failures below are caused by the move
    expect(() => mod.conns.credentialsFromRow(row)).not.toThrow();
    // moved into the other column
    expect(() => mod.conns.credentialsFromRow({ ...row, refresh_token_enc: row.access_token_enc })).toThrow();
    // moved to another row: the same ciphertext, but presented as a different connection id
    expect(() => mod.conns.credentialsFromRow({ ...row, id: randomUUID() })).toThrow();
  });

  it("a connection that needs reconnecting fails the post BEFORE any request is made", async () => {
    await mod.pool.query("update connections set status = 'expired' where id = $1", [connectionId]);
    const r = await mod.postNow({ workspaceId, userId, connectionId, clientRequestId: randomUUID(), text: "x" });
    expect(r).toMatchObject({ ok: false, code: "connection_inactive" });
    await mod.pool.query("update connections set status = 'active' where id = $1", [connectionId]);
  });

  it("S-135 F7: a platform nobody has a provider for fails BEFORE any request, in plain words with the platform's name (not its raw id)", async () => {
    const { variantId } = await newPost("no provider for this one");
    await mod.pool.query("update connections set platform = 'x' where id = $1", [connectionId]);
    try {
      expect(await mod.publishVariant(variantId, () => null)).toBe("claimed-and-finished");
    } finally {
      await mod.pool.query("update connections set platform = 'bluesky' where id = $1", [connectionId]);
    }
    const a = await attempts(variantId);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ status: "failed", error_code: "no_provider", error_message: "Spectravo cannot post to X yet. Nothing was posted." });
    expect(a[0].error_message).not.toContain('"');
  });

  it("S-159 F7: a Bluesky login with NO refresh token is a damaged row: cannot_decrypt, nothing sent (only a provider that says refresh 'none' may lack one)", async () => {
    // The one-line seam in callProvider: refreshTokenOptional = (capabilities.refresh === "none"). With `true` for everybody (Skeptic mutation K20)
    // a damaged Bluesky row would be read as a login without a refresh token and the post would be sent with a half-login.
    const { variantId } = await newPost("damaged bluesky login");
    const saved = (await mod.pool.query("select refresh_token_enc from connections where id = $1", [connectionId])).rows[0].refresh_token_enc as string;
    expect(saved).toBeTruthy();
    await mod.pool.query("update connections set refresh_token_enc = null where id = $1", [connectionId]);
    const sentBefore = fake.count("/xrpc/com.atproto.repo.createRecord");
    try {
      expect(await mod.publishVariant(variantId)).toBe("claimed-and-finished");
    } finally {
      await mod.pool.query("update connections set refresh_token_enc = $2 where id = $1", [connectionId, saved]);
    }
    const a = await attempts(variantId);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ status: "failed", error_code: "cannot_decrypt" });
    expect(String(a[0].error_message)).toContain("could not unlock the saved Bluesky login");
    expect(fake.count("/xrpc/com.atproto.repo.createRecord")).toBe(sentBefore); // nothing was sent
  });

  it("rejects empty and too-long text before touching the database", async () => {
    expect(await mod.postNow({ workspaceId, userId, connectionId, clientRequestId: randomUUID(), text: "  " })).toMatchObject({ ok: false, code: "empty" });
    expect(await mod.postNow({ workspaceId, userId, connectionId, clientRequestId: randomUUID(), text: "x".repeat(301) })).toMatchObject({ ok: false, code: "over_limit" });
  });

  // S-190: the publish queue is shared with every other test file, and those leave due publish jobs behind (queue-backlog-guard.ts keeps
  // that number under DUE_BACKLOG_BUDGET). A queue is first-in-first-out, so the job of the test below waits behind all of them, and
  // one job per 0.5 s poll (the old setting of this worker) is 2 jobs a second: ~100 jobs ahead took 50 s, over the 30 s wait (main CI
  // went red on 0bb8269; numbers in work/builder/s190-report.md). So this worker takes a batch per fetch and keeps fetching while the
  // batches come back full. It is still the app's own handlePublish on the app's own PUBLISH_QUEUE, fed by the app's own enqueue; only
  // how many jobs one fetch takes differs from production. The backlog is cleared the way any worker clears it, by running those jobs:
  // no other file's job is deleted or edited.
  const dueAhead = async () =>
    Number(
      (await mod.pool.query("select count(*)::int as n from pgboss.job where name = $1 and state in ('created', 'retry') and start_after <= now()", [
        mod.queue.PUBLISH_QUEUE,
      ])).rows[0].n,
    );
  async function postGoesLiveThroughTheRealQueue(text: string) {
    const boss = mod.queue.createBoss("worker");
    await boss.start();
    try {
      await boss.createQueue(mod.queue.PUBLISH_QUEUE);
      const ahead = await dueAhead();
      // Fails at once and says why, instead of 30 s later with "expected 'scheduled' to be 'published'".
      expect(ahead, `${ahead} due publish jobs were waiting before this test; the budget is ${DUE_BACKLOG_BUDGET}. A test file leaves its jobs behind: see queue-backlog-budget.ts`).toBeLessThanOrEqual(DUE_BACKLOG_BUDGET);
      await boss.work(mod.queue.PUBLISH_QUEUE, { pollingIntervalSeconds: 0.5, batchSize: 25, burstWhenBatchFull: true }, mod.handlePublish);
      const { variantId } = await newPost(text);
      const jobState = async () =>
        (await mod.pool.query("select state from pgboss.job where name = $1 and data->>'variantId' = $2", [mod.queue.PUBLISH_QUEUE, variantId])).rows.map((r) => r.state as string);
      const deadline = Date.now() + 30_000;
      let status = "";
      while (Date.now() < deadline) {
        status = (await variant(variantId)).status;
        if (status === "published") break;
        await new Promise((r) => setTimeout(r, 250));
      }
      const explain = async () =>
        `still '${status}' after 30 s; ${ahead} due jobs were ahead at the start, ${await dueAhead()} are due now; this test's job is ${(await jobState()).join(",")}`;
      expect(status, status === "published" ? "" : await explain()).toBe("published");
      // The job this post's own enqueue made is the one that was run: handed over and finished, not left active or created.
      await vi.waitFor(async () => expect(await jobState()).toEqual(["completed"]), { timeout: 10_000, interval: 250 });
    } finally {
      await boss.stop({ graceful: true, timeout: 10_000 });
    }
  }

  it("through the real queue: pg-boss hands the job to the worker handler, post goes live", async () => {
    await postGoesLiveThroughTheRealQueue("via the queue");
  }, 60_000);

  it("through the real queue behind 300 due jobs of other tests: still goes live (S-190: the old one-job-per-poll worker needed ~150 s)", async () => {
    // 300 due jobs for real (draft) variants of THIS file's workspace, the shape other files leave behind: handlePublish skips them.
    // They are ahead of the job below in the queue. The variants go with the workspace in afterAll; the jobs are deleted here.
    const n = 300;
    await mod.pool.query("insert into posts (workspace_id, user_id, client_request_id, body) select $1, $2, gen_random_uuid(), 'backlog' from generate_series(1, $3::int)", [workspaceId, userId, n]);
    await mod.pool.query(
      "insert into post_variants (workspace_id, post_id, pending_platform, body, status) select workspace_id, id, 'bluesky', 'backlog', 'draft' from posts where workspace_id = $1 and body = 'backlog'",
      [workspaceId],
    );
    const seeded = await mod.pool.query(
      "insert into pgboss.job (name, data) select $2, jsonb_build_object('variantId', v.id) from post_variants v where v.workspace_id = $1 and v.body = 'backlog' returning id",
      [workspaceId, mod.queue.PUBLISH_QUEUE],
    );
    expect(seeded.rowCount).toBe(n);
    const ids = seeded.rows.map((r) => r.id as string);
    try {
      await postGoesLiveThroughTheRealQueue("via the queue, behind a backlog");
      // every seeded job was run too (that is how the queue got to ours); none was skipped over
      const left = await mod.pool.query("select count(*)::int as n from pgboss.job where id = any($1::uuid[]) and state <> 'completed'", [ids]);
      expect(left.rows[0].n).toBe(0);
    } finally {
      await mod.pool.query("delete from pgboss.job where name = $2 and id = any($1::uuid[])", [ids, mod.queue.PUBLISH_QUEUE]);
    }
  }, 90_000);

  it("no token or password ever reached a log line", () => {
    const text = logged.join("\n");
    expect(text.length).toBeGreaterThan(0); // the worker did log things
    for (const secret of [...fake.issued, fake.appPassword, fake.mainPassword]) {
      expect(text).not.toContain(secret);
    }
  });
});
