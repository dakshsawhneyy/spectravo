// Checks that the database REALLY refuses the bad states the schema is meant to
// make impossible, and still allows the good ones (e.g. a retry after a failure).
//
//   DATABASE_URL=postgres://... node scripts/check-db-constraints.mjs
//
// Run it against a database that has just been migrated (CI does exactly that, on a
// fresh empty Postgres). Everything happens inside ONE transaction that is always
// rolled back, so it leaves no rows behind. Exit code 1 if any case fails.
import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set.");
  process.exit(2);
}

const client = new pg.Client({ connectionString: url });
await client.connect();

let failed = 0;
let n = 0;

function report(ok, name, detail) {
  n += 1;
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${String(n).padStart(2, "0")}  ${name}${detail ? `  -> ${detail}` : ""}`);
}

// Run `fn` inside a savepoint that is always rolled back, so cases do not affect each other.
async function isolated(fn) {
  await client.query("savepoint case_sp");
  try {
    return await fn();
  } catch (e) {
    report(false, "unexpected error inside a check", `${e.code ?? ""} ${e.message}`);
  } finally {
    await client.query("rollback to savepoint case_sp");
    await client.query("release savepoint case_sp");
  }
}

// The statement must be REJECTED, by the expected SQLSTATE and constraint.
async function mustFail(name, text, values, { code, constraint }) {
  await isolated(async () => {
    try {
      await client.query(text, values);
      report(false, name, "was ACCEPTED (should have been rejected)");
    } catch (e) {
      const ok = e.code === code && (!constraint || e.constraint === constraint);
      report(ok, name, `rejected: ${e.code} ${e.constraint ?? ""}${ok ? "" : `  (expected ${code} ${constraint ?? ""}; message: ${e.message})`}`);
    }
  });
}

// The statement must be ACCEPTED.
async function mustWork(name, fn) {
  await isolated(async () => {
    try {
      const extra = await fn();
      report(true, name, extra);
    } catch (e) {
      report(false, name, `was rejected: ${e.code} ${e.constraint ?? ""} ${e.message}`);
    }
  });
}

const one = async (text, values) => (await client.query(text, values)).rows[0];

try {
  await client.query("begin");

  // ---- fixtures: two workspaces, each with a user, a connection and a post ----
  const wsA = (await one("insert into workspaces (name) values ('A') returning id")).id;
  const wsB = (await one("insert into workspaces (name) values ('B') returning id")).id;
  const userA = (await one("insert into users (workspace_id, email) values ($1, 'a@example.com') returning id", [wsA])).id;
  const userB = (await one("insert into users (workspace_id, email) values ($1, 'b@example.com') returning id", [wsB])).id;
  const insConn = (ws, user, platform, acct) =>
    one(
      `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version)
       values ($1, $2, $3, $4, $4, 'ciphertext', 1) returning id`,
      [ws, user, platform, acct],
    ).then((r) => r.id);
  const connAx = await insConn(wsA, userA, "x", "acct-x");
  const connBx = await insConn(wsB, userB, "x", "acct-x");
  const insPost = (ws, user, reqId = crypto.randomUUID()) =>
    one("insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, $3, 'hi') returning id", [ws, user, reqId]).then((r) => r.id);
  const postA = await insPost(wsA, userA);
  const postB = await insPost(wsB, userB);
  const insVariant = (ws, post, conn, status = "draft", extra = "") =>
    one(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status ${extra ? ", scheduled_at, scheduled_timezone" : ""})
       values ($1, $2, $3, 'hi', $4 ${extra ? ", now(), 'UTC'" : ""}) returning id`,
      [ws, post, conn, status],
    ).then((r) => r.id);
  const variantA = await insVariant(wsA, postA, connAx);
  const variantB = await insVariant(wsB, postB, connBx);
  const insAttempt = (ws, variant, num, status, extraCols = "", extraVals = "") =>
    client.query(
      `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status, finished_at ${extraCols})
       values ($1, $2, $3, $2::uuid::text || ':' || $3::int::text, $4, ${status === "started" ? "null" : "now()"} ${extraVals})`,
      [ws, variant, num, status],
    );

  console.log("--- cross-workspace rows (F5 / A10): composite foreign keys ---");
  await mustFail("connection owned by a user of ANOTHER workspace", `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version) values ($1, $2, 'bluesky', 'z', 'z', 'c', 1)`, [wsA, userB], { code: "23503", constraint: "connections_user_fk" });
  await mustFail("post owned by a user of ANOTHER workspace", `insert into posts (workspace_id, user_id, client_request_id, body) values ($1, $2, gen_random_uuid(), 'hi')`, [wsA, userB], { code: "23503", constraint: "posts_user_fk" });
  await mustFail("variant in workspace A pointing at a post of workspace B", `insert into post_variants (workspace_id, post_id, connection_id, body) values ($1, $2, $3, 'hi')`, [wsA, postB, connAx], { code: "23503", constraint: "post_variants_post_fk" });
  await mustFail("variant in workspace A pointing at a connection of workspace B", `insert into post_variants (workspace_id, post_id, connection_id, body) values ($1, $2, $3, 'hi')`, [wsA, postA, connBx], { code: "23503", constraint: "post_variants_connection_fk" });
  await mustFail("attempt in workspace A pointing at a variant of workspace B", `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key) values ($1, $2, 1, $2::uuid::text || ':1')`, [wsA, variantB], { code: "23503", constraint: "publish_attempts_variant_fk" });
  await mustWork("platform column is gone from post_variants (derived from the connection)", async () => {
    const r = await one("select count(*)::int as n from information_schema.columns where table_name = 'post_variants' and column_name = 'platform'");
    if (r.n !== 0) throw new Error("post_variants.platform still exists");
  });

  console.log("--- status CHECKs (A12) ---");
  await mustFail("variant with a made-up status", `insert into post_variants (workspace_id, post_id, connection_id, body, status) values ($1, $2, $3, 'hi', 'bogus')`, [wsA, postA, connAx], { code: "23514", constraint: "post_variants_status_known" });
  await mustFail("variant 'scheduled' without scheduled_at", `insert into post_variants (workspace_id, post_id, connection_id, body, status) values ($1, $2, $3, 'hi', 'scheduled')`, [wsA, await insPost(wsA, userA), connAx], { code: "23514", constraint: "post_variants_scheduled_has_time" });
  await mustWork("variant 'scheduled' WITH scheduled_at is accepted", async () => { await insVariant(wsA, await insPost(wsA, userA), connAx, "scheduled", "time"); });
  await mustFail("attempt with a made-up status", `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status) values ($1, $2, 1, $2::uuid::text || ':1', 'bogus')`, [wsA, variantA], { code: "23514", constraint: "publish_attempts_status_known" });
  await mustFail("attempt 'succeeded' without external_post_id", `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key, status) values ($1, $2, 1, $2::uuid::text || ':1', 'succeeded')`, [wsA, variantA], { code: "23514", constraint: "publish_attempts_succeeded_has_post_id" });
  await mustWork("attempt 'succeeded' WITH external_post_id is accepted", async () => { await insAttempt(wsA, variantA, 1, "succeeded", ", external_post_id", ", 'ext-1'"); });
  await mustFail("attempt idempotency_key not equal to <variant>:<attempt number>", `insert into publish_attempts (workspace_id, post_variant_id, attempt_number, idempotency_key) values ($1, $2, 1, 'whatever')`, [wsA, variantA], { code: "23514", constraint: "publish_attempts_key_format" });

  console.log("--- attempt model (F6 / A2 / A3) ---");
  await isolated(async () => {
    await insAttempt(wsA, variantA, 1, "failed", ", error_code", ", 'http_400'");
    try {
      await insAttempt(wsA, variantA, 1, "failed", ", error_code", ", 'http_400'");
      report(false, "same (variant, attempt_number) twice", "was ACCEPTED");
    } catch (e) {
      const ok = e.code === "23505" && ["publish_attempts_variant_attempt_unique", "publish_attempts_idempotency_key_unique"].includes(e.constraint);
      report(ok, "same (variant, attempt_number) twice", `rejected: ${e.code} ${e.constraint}`);
    }
  });
  for (const live of ["started", "succeeded", "unknown"]) {
    await isolated(async () => {
      const cols = live === "succeeded" ? [", external_post_id", ", 'ext-1'"] : ["", ""];
      await insAttempt(wsA, variantA, 1, live, ...cols);
      try {
        await insAttempt(wsA, variantA, 2, "started");
        report(false, `attempt 2 while attempt 1 is '${live}'`, "was ACCEPTED");
      } catch (e) {
        report(e.code === "23505" && e.constraint === "publish_attempts_one_live_per_variant", `attempt 2 while attempt 1 is '${live}' is refused`, `rejected: ${e.code} ${e.constraint}`);
      }
    });
  }
  await mustWork("retry: attempt 2 is allowed after attempt 1 'failed' (A3: a retry must be possible)", async () => {
    await insAttempt(wsA, variantA, 1, "failed", ", error_code", ", 'http_400'");
    await insAttempt(wsA, variantA, 2, "started");
  });
  await mustWork("three attempts: failed, failed, started", async () => {
    await insAttempt(wsA, variantA, 1, "failed", ", error_code", ", 'e'");
    await insAttempt(wsA, variantA, 2, "failed", ", error_code", ", 'e'");
    await insAttempt(wsA, variantA, 3, "started");
  });

  console.log("--- double submit (A6) ---");
  const reqId = crypto.randomUUID();
  await isolated(async () => {
    await insPost(wsA, userA, reqId);
    try {
      await insPost(wsA, userA, reqId);
      report(false, "second post with the same client_request_id in the same workspace", "was ACCEPTED");
    } catch (e) {
      report(e.code === "23505" && e.constraint === "posts_ws_request_unique", "second post with the same client_request_id in the same workspace is refused", `rejected: ${e.code} ${e.constraint}`);
    }
  });
  await mustWork("the same client_request_id in ANOTHER workspace is fine", async () => {
    await insPost(wsA, userA, reqId);
    await insPost(wsB, userB, reqId);
  });

  console.log("--- scheduling and alerts (M3) ---");
  const freshPostA = () => insPost(wsA, userA);
  const variantWith = async (status, retryAt) =>
    one(
      `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, retry_at)
       values ($1, $2, $3, 'hi', $4, now(), $5) returning id`,
      [wsA, await freshPostA(), connAx, status, retryAt],
    ).then((r) => r.id);
  for (const s of ["cancelled", "missed"]) {
    await mustWork(`variant status '${s}' is accepted`, async () => { await variantWith(s, null); });
  }
  await mustWork("a 'scheduled' variant may carry retry_at", async () => { await variantWith("scheduled", new Date(Date.now() + 60000)); });
  for (const s of ["publishing", "failed", "cancelled", "missed", "published"]) {
    await mustFail(`retry_at on a '${s}' variant is refused`, `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, retry_at) values ($1, $2, $3, 'hi', $4, now(), now())`, [wsA, await freshPostA(), connAx, s], { code: "23514", constraint: "post_variants_retry_only_when_scheduled" });
  }
  const insAlert = (ws, variant, kind, channel, key, status = "pending") =>
    client.query(
      `insert into alerts (workspace_id, post_variant_id, kind, channel, dedupe_key, status) values ($1, $2, $3, $4, $5, $6)`,
      [ws, variant, kind, channel, key, status],
    );
  await mustWork("an alert row is accepted", async () => { await insAlert(wsA, variantA, "live", "discord", `live:${variantA}:1:discord`); });
  await mustFail("alert with a made-up kind", `insert into alerts (workspace_id, post_variant_id, kind, channel, dedupe_key) values ($1, $2, 'bogus', 'discord', 'k1')`, [wsA, variantA], { code: "23514", constraint: "alerts_kind_known" });
  await mustFail("alert with a made-up channel", `insert into alerts (workspace_id, post_variant_id, kind, channel, dedupe_key) values ($1, $2, 'live', 'carrier-pigeon', 'k2')`, [wsA, variantA], { code: "23514", constraint: "alerts_channel_known" });
  await mustFail("alert with a made-up status", `insert into alerts (workspace_id, post_variant_id, kind, channel, dedupe_key, status) values ($1, $2, 'live', 'discord', 'k3', 'bogus')`, [wsA, variantA], { code: "23514", constraint: "alerts_status_known" });
  await isolated(async () => {
    await insAlert(wsA, variantA, "failed", "ntfy", "same-key");
    try {
      await insAlert(wsA, variantA, "failed", "ntfy", "same-key");
      report(false, "the same alert event twice (same dedupe_key)", "was ACCEPTED");
    } catch (e) {
      report(e.code === "23505" && e.constraint === "alerts_dedupe_key_unique", "the same alert event twice (same dedupe_key) is refused", `rejected: ${e.code} ${e.constraint}`);
    }
  });
  await mustFail("alert in workspace A pointing at a variant of workspace B", `insert into alerts (workspace_id, post_variant_id, kind, channel, dedupe_key) values ($1, $2, 'live', 'discord', 'k4')`, [wsA, variantB], { code: "23503", constraint: "alerts_variant_fk" });
  await mustWork("deleting a variant deletes its alerts (CASCADE)", async () => {
    const v = await variantWith("scheduled", null);
    await insAlert(wsA, v, "missed", "discord", `missed:${v}:0:discord`);
    await client.query("delete from post_variants where id = $1", [v]);
    const r = await one("select count(*)::int as n from alerts where post_variant_id = $1", [v]);
    if (r.n !== 0) throw new Error("alert rows survived");
  });

  console.log("--- M4 composer: drafts, pending tabs, thread positions (migration 0003) ---");
  const insPending = (ws, post, platform, pos = 0, status = "draft", included = true) =>
    client.query(
      `insert into post_variants (workspace_id, post_id, connection_id, pending_platform, body, status, thread_position, included)
       values ($1, $2, null, $3, 'hi', $4, $5, $6)`,
      [ws, post, platform, status, pos, included],
    );
  await mustWork("a draft tab with no account yet (pending_platform) is accepted", async () => { await insPending(wsA, await insPost(wsA, userA), "x"); });
  await mustFail("a tab with neither a connection nor a pending platform", `insert into post_variants (workspace_id, post_id, body) values ($1, $2, 'hi')`, [wsA, postA], { code: "23514", constraint: "post_variants_connection_xor_pending" });
  await mustFail("a tab with BOTH a connection and a pending platform", `insert into post_variants (workspace_id, post_id, connection_id, pending_platform, body) values ($1, $2, $3, 'x', 'hi')`, [wsA, await insPost(wsA, userA), connAx], { code: "23514", constraint: "post_variants_connection_xor_pending" });
  await mustFail("a pending tab for a made-up platform", `insert into post_variants (workspace_id, post_id, pending_platform, body) values ($1, $2, 'myspace', 'hi')`, [wsA, await insPost(wsA, userA)], { code: "23514", constraint: "post_variants_pending_platform_known" });
  await mustFail("a pending tab that is not a draft ('scheduled')", `insert into post_variants (workspace_id, post_id, pending_platform, body, status, scheduled_at) values ($1, $2, 'x', 'hi', 'scheduled', now())`, [wsA, await insPost(wsA, userA)], { code: "23514", constraint: "post_variants_pending_only_draft" });
  await mustFail("a tab that is left out (included=false) but not a draft", `insert into post_variants (workspace_id, post_id, connection_id, body, status, scheduled_at, included) values ($1, $2, $3, 'hi', 'scheduled', now(), false)`, [wsA, await insPost(wsA, userA), connAx], { code: "23514", constraint: "post_variants_included_or_draft" });
  await mustWork("a draft tab that is left out (included=false) is accepted", async () => { await insPending(wsA, await insPost(wsA, userA), "linkedin", 0, "draft", false); });
  await mustFail("a negative thread_position", `insert into post_variants (workspace_id, post_id, connection_id, body, thread_position) values ($1, $2, $3, 'hi', -1)`, [wsA, await insPost(wsA, userA), connAx], { code: "23514", constraint: "post_variants_thread_position_nonneg" });
  await isolated(async () => {
    const p = await insPost(wsA, userA);
    await insVariant(wsA, p, connAx);
    try {
      await insVariant(wsA, p, connAx);
      report(false, "the same connection twice on one post at the same thread position", "was ACCEPTED");
    } catch (e) {
      report(e.code === "23505" && e.constraint === "post_variants_post_connection_position_unique", "the same connection twice on one post at the same thread position is refused", `rejected: ${e.code} ${e.constraint}`);
    }
  });
  await mustWork("a SECOND row on the same connection at thread_position 1 (a chained thread) is accepted", async () => {
    const p = await insPost(wsA, userA);
    await insVariant(wsA, p, connAx);
    await client.query(`insert into post_variants (workspace_id, post_id, connection_id, body, thread_position) values ($1, $2, $3, 'part 2', 1)`, [wsA, p, connAx]);
  });
  await isolated(async () => {
    const p = await insPost(wsA, userA);
    await insPending(wsA, p, "x");
    try {
      await insPending(wsA, p, "x");
      report(false, "two pending X tabs on one post at the same thread position", "was ACCEPTED");
    } catch (e) {
      report(e.code === "23505" && e.constraint === "post_variants_post_pending_position_unique", "two pending X tabs on one post at the same thread position are refused", `rejected: ${e.code} ${e.constraint}`);
    }
  });
  await mustWork("pending tabs of different platforms on one post, and X at position 1, are accepted", async () => {
    const p = await insPost(wsA, userA);
    await insPending(wsA, p, "x");
    await insPending(wsA, p, "linkedin");
    await insPending(wsA, p, "x", 1);
  });
  await mustWork("binding a pending tab to a connection (the 'connect X' step) is one UPDATE and keeps the text", async () => {
    const p = await insPost(wsA, userA);
    await insPending(wsA, p, "x");
    const r = await client.query("update post_variants set connection_id = $2, pending_platform = null where post_id = $1 and pending_platform = 'x' returning body, status", [p, connAx]);
    if (r.rowCount !== 1 || r.rows[0].body !== "hi" || r.rows[0].status !== "draft") throw new Error("bind failed");
  });
  await mustWork("new posts start at revision 1; new tabs start linked and included at thread_position 0", async () => {
    const r = await one("select p.revision, v.linked, v.included, v.thread_position from posts p join post_variants v on v.post_id = p.id where v.id = $1", [variantA]);
    if (r.revision !== 1 || r.linked !== true || r.included !== true || r.thread_position !== 0) throw new Error(JSON.stringify(r));
  });
  const sugg = (variant, status = "shown", source = "rules", hash = crypto.randomUUID()) =>
    client.query(
      `insert into variant_suggestions (workspace_id, post_variant_id, source, producer, base_text, suggested_text, status, content_hash) values ($1, $2, $3, 'fit@1', 'a', 'b', $4, $5)`,
      [wsA, variant, source, status, hash],
    );
  await mustWork("a suggestion row is accepted", async () => { await sugg(variantA); });
  await mustFail("a suggestion with a made-up source", `insert into variant_suggestions (workspace_id, post_variant_id, source, producer, base_text, suggested_text, content_hash) values ($1, $2, 'oracle', 'x', 'a', 'b', 'h1')`, [wsA, variantA], { code: "23514", constraint: "variant_suggestions_source_known" });
  await mustFail("a suggestion with a made-up status", `insert into variant_suggestions (workspace_id, post_variant_id, source, producer, base_text, suggested_text, status, content_hash) values ($1, $2, 'rules', 'x', 'a', 'b', 'bogus', 'h2')`, [wsA, variantA], { code: "23514", constraint: "variant_suggestions_status_known" });
  await mustFail("a suggestion in workspace A pointing at a tab of workspace B", `insert into variant_suggestions (workspace_id, post_variant_id, source, producer, base_text, suggested_text, content_hash) values ($1, $2, 'rules', 'x', 'a', 'b', 'h3')`, [wsA, variantB], { code: "23503", constraint: "variant_suggestions_variant_fk" });
  await isolated(async () => {
    await sugg(variantA, "shown", "rules", "same-hash");
    try {
      await sugg(variantA, "shown", "rules", "same-hash");
      report(false, "the same suggestion twice on one tab", "was ACCEPTED");
    } catch (e) {
      report(e.code === "23505" && e.constraint === "variant_suggestions_variant_hash_unique", "the same suggestion twice on one tab is refused", `rejected: ${e.code} ${e.constraint}`);
    }
  });
  await mustFail("a 'copied' snapshot in workspace A pointing at a tab of workspace B", `insert into variant_copies (workspace_id, post_variant_id, text) values ($1, $2, 'copied text')`, [wsA, variantB], { code: "23503", constraint: "variant_copies_variant_fk" });
  await mustWork("deleting a tab deletes its suggestions and copies (CASCADE)", async () => {
    const p = await insPost(wsA, userA);
    const v = await insVariant(wsA, p, connAx);
    await sugg(v);
    await client.query("insert into variant_copies (workspace_id, post_variant_id, text) values ($1, $2, 'c')", [wsA, v]);
    await client.query("delete from posts where id = $1", [p]);
    const r = await one("select (select count(*) from variant_suggestions where post_variant_id = $1)::int + (select count(*) from variant_copies where post_variant_id = $1)::int as n", [v]);
    if (r.n !== 0) throw new Error("rows survived");
  });

  console.log("--- M5: platform apps, oauth states, one account per platform, account-level alerts (migration 0004) ---");
  const insApp = (ws, platform, source = "user") =>
    client.query(
      `insert into platform_apps (workspace_id, platform, client_id, client_secret_enc, key_version, redirect_uri, credential_source)
       values ($1, $2, 'client-id', 'ciphertext', 1, 'http://127.0.0.1:3000/api/oauth/' || $2 || '/callback', $3)`,
      [ws, platform, source],
    );
  await mustWork("a platform_apps row for X is accepted", async () => { await insApp(wsA, "x"); });
  await mustFail("platform_apps with credential_source 'platform' (the CHECK is permanent: a self-host database cannot hold a platform-managed credential)", `insert into platform_apps (workspace_id, platform, client_id, client_secret_enc, key_version, redirect_uri, credential_source) values ($1, 'x', 'c', 'e', 1, 'http://127.0.0.1:3000/api/oauth/x/callback', 'platform')`, [wsA], { code: "23514", constraint: "platform_apps_credential_source_user_only" });
  await mustFail("platform_apps with credential_source 'hosted'", `insert into platform_apps (workspace_id, platform, client_id, client_secret_enc, key_version, redirect_uri, credential_source) values ($1, 'linkedin', 'c', 'e', 1, 'http://127.0.0.1:3000/api/oauth/linkedin/callback', 'hosted')`, [wsA], { code: "23514", constraint: "platform_apps_credential_source_user_only" });
  await mustFail("platform_apps for a platform that has no OAuth (bluesky)", `insert into platform_apps (workspace_id, platform, client_id, client_secret_enc, key_version, redirect_uri) values ($1, 'bluesky', 'c', 'e', 1, 'http://127.0.0.1:3000/x')`, [wsA], { code: "23514", constraint: "platform_apps_platform_known" });
  await isolated(async () => {
    await insApp(wsA, "linkedin");
    try {
      await insApp(wsA, "linkedin");
      report(false, "two platform_apps rows for the same workspace and platform", "was ACCEPTED");
    } catch (e) {
      report(e.code === "23505" && e.constraint === "platform_apps_ws_platform_unique", "two platform_apps rows for the same workspace and platform are refused", `rejected: ${e.code} ${e.constraint}`);
    }
  });
  const insState = (ws, user, platform = "x", purpose = "connect", extraCols = "", extraVals = []) =>
    client.query(
      `insert into oauth_states (workspace_id, user_id, platform, state_hash, redirect_uri, purpose, expires_at ${extraCols})
       values ($1, $2, $3, 'hash-' || gen_random_uuid()::text, 'http://127.0.0.1:3000/api/oauth/x/callback', $4, now() + interval '10 minutes' ${extraVals.length ? ", " + extraVals.map((_, i) => `$${i + 5}`).join(", ") : ""})`,
      [ws, user, platform, purpose, ...extraVals],
    );
  await mustWork("an oauth_states row is accepted", async () => { await insState(wsA, userA); });
  await mustFail("oauth_states for a user of ANOTHER workspace", `insert into oauth_states (workspace_id, user_id, platform, state_hash, redirect_uri, purpose, expires_at) values ($1, $2, 'x', 'h-other', 'r', 'connect', now())`, [wsA, userB], { code: "23503", constraint: "oauth_states_user_fk" });
  await mustFail("oauth_states with a made-up purpose", `insert into oauth_states (workspace_id, user_id, platform, state_hash, redirect_uri, purpose, expires_at) values ($1, $2, 'x', 'h-p', 'r', 'bogus', now())`, [wsA, userA], { code: "23514", constraint: "oauth_states_purpose_known" });
  await mustFail("oauth_states with a verifier but no key version (a verifier nobody can decrypt)", `insert into oauth_states (workspace_id, user_id, platform, state_hash, redirect_uri, purpose, expires_at, code_verifier_enc) values ($1, $2, 'x', 'h-v', 'r', 'connect', now(), 'c')`, [wsA, userA], { code: "23514", constraint: "oauth_states_verifier_has_key_version" });
  await isolated(async () => {
    await client.query(`insert into oauth_states (workspace_id, user_id, platform, state_hash, redirect_uri, purpose, expires_at) values ($1, $2, 'x', 'same-hash', 'r', 'connect', now())`, [wsA, userA]);
    try {
      await client.query(`insert into oauth_states (workspace_id, user_id, platform, state_hash, redirect_uri, purpose, expires_at) values ($1, $2, 'linkedin', 'same-hash', 'r', 'connect', now())`, [wsA, userA]);
      report(false, "the same state hash twice", "was ACCEPTED");
    } catch (e) {
      report(e.code === "23505" && e.constraint === "oauth_states_state_hash_unique", "the same state hash twice is refused", `rejected: ${e.code} ${e.constraint}`);
    }
  });
  await mustFail("a SECOND 'x' connection in the same workspace (different account) is refused by the unique index (test 40)", `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version) values ($1, $2, 'x', 'another-x-account', 'other', 'c', 1)`, [wsA, userA], { code: "23505", constraint: "connections_one_per_platform_m5" });
  await mustFail("a second 'linkedin' connection in one workspace is refused", `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version) select $1, $2, 'linkedin', 'li-' || n, 'li', 'c', 1 from generate_series(1, 2) n`, [wsA, userA], { code: "23505", constraint: "connections_one_per_platform_m5" });
  await mustWork("several Bluesky connections in one workspace are still allowed (the index is partial)", async () => {
    await insConn(wsA, userA, "bluesky", "bsky-1");
    await insConn(wsA, userA, "bluesky", "bsky-2");
  });
  await mustFail("a connection with a made-up status", `insert into connections (workspace_id, user_id, platform, external_account_id, account_label, access_token_enc, key_version, status) values ($1, $2, 'bluesky', 'st', 'st', 'c', 1, 'bogus')`, [wsA, userA], { code: "23514", constraint: "connections_status_known" });
  const insConnAlert = (ws, conn, kind, key) =>
    client.query(`insert into alerts (workspace_id, connection_id, kind, channel, dedupe_key) values ($1, $2, $3, 'discord', $4)`, [ws, conn, kind, key]);
  await mustWork("an account-level alert (connection_expired, no post) is accepted", async () => { await insConnAlert(wsA, connAx, "connection_expired", "ce-1"); });
  await mustFail("an alert about BOTH a post and an account", `insert into alerts (workspace_id, post_variant_id, connection_id, kind, channel, dedupe_key) values ($1, $2, $3, 'live', 'discord', 'both-1')`, [wsA, variantA, connAx], { code: "23514", constraint: "alerts_one_subject" });
  await mustFail("an alert about NEITHER a post nor an account", `insert into alerts (workspace_id, kind, channel, dedupe_key) values ($1, 'live', 'discord', 'neither-1')`, [wsA], { code: "23514", constraint: "alerts_one_subject" });
  await mustFail("an account-level alert in workspace A pointing at a connection of workspace B", `insert into alerts (workspace_id, connection_id, kind, channel, dedupe_key) values ($1, $2, 'connection_expired', 'discord', 'xws-1')`, [wsA, connBx], { code: "23503", constraint: "alerts_connection_fk" });
  await mustWork("the three new alert kinds are accepted", async () => {
    await insConnAlert(wsA, connAx, "connection_expiring", "k-expiring");
    await client.query(`insert into alerts (workspace_id, post_variant_id, kind, channel, dedupe_key) values ($1, $2, 'check_needed', 'ntfy', 'k-check')`, [wsA, variantA]);
  });

  console.log("--- deleting things (F2) ---");
  await mustFail("delete a user who still owns a connection (RESTRICT)", `delete from users where id = $1`, [userA], { code: "23503", constraint: "connections_user_fk" });
  await mustFail("delete a connection that still has variants (RESTRICT)", `delete from connections where id = $1`, [connAx], { code: "23503", constraint: "post_variants_connection_fk" });
  await mustWork("delete a whole workspace (cascades; the one way to erase everything)", async () => {
    await insAttempt(wsA, variantA, 1, "failed", ", error_code", ", 'e'");
    await client.query("delete from workspaces where id = $1", [wsA]);
    const r = await one(
      `select (select count(*) from users where workspace_id = $1)::int + (select count(*) from connections where workspace_id = $1)::int
            + (select count(*) from posts where workspace_id = $1)::int + (select count(*) from post_variants where workspace_id = $1)::int
            + (select count(*) from publish_attempts where workspace_id = $1)::int as left_over`,
      [wsA],
    );
    if (r.left_over !== 0) throw new Error(`${r.left_over} rows left over`);
    return "0 rows left in any table";
  });
  await mustWork("delete a post: its variants AND their publish history go too (CASCADE, accepted for v1; NOT 'no silent data loss')", async () => {
    await insAttempt(wsA, variantA, 1, "failed", ", error_code", ", 'e'");
    await client.query("delete from posts where id = $1", [postA]);
    const r = await one("select count(*)::int as n from publish_attempts where post_variant_id = $1", [variantA]);
    if (r.n !== 0) throw new Error("attempt rows survived");
    return "attempt rows deleted along with the post";
  });
} finally {
  await client.query("rollback").catch(() => {});
  await client.end();
}

console.log(`\n${n - failed}/${n} checks passed`);
process.exit(failed ? 1 : 0);
