// The export's ALLOW-LIST (M6, S-155): every column of every table in src/db/schema.ts has one decision written down here.
//
//   exported  the export may read it AND write it into the file (a post's text, a status, a time, an account's name).
//   filter    the export may read it to find or join rows (workspace_id, a foreign key), but it never goes into the file.
//   left_out  harmless, but NOT in the export (today). Moving it to `exported` is a decision with a test, not an accident.
//   secret    a credential, or something that lets another person act as you or read what is hidden: tokens and their key versions,
//             password hash, two-factor secret and recovery codes, session and known-browser hashes, OAuth state, app secrets, the
//             idempotency and platform keys, anything in a generic key/value store. NEVER read by the export, in any form.
//
// WHY AN ALLOW-LIST: a deny-list (a list of secret column names) is silent about a column added next month. src/repo-safety/export-columns.test.ts
// compares this file with schema.ts and with the real database: a column that is not written down here FAILS the test, so whoever adds
// it has to say which of the four it is. Over-classify when unsure: `secret` costs nothing, a leaked column cannot be taken back.
// export.ts is checked against this file too: every column its queries name must be `exported` or `filter`, and no `secret` name may appear.

export type ColumnClass = "exported" | "filter" | "left_out" | "secret";

const list = (s: string): string[] => s.split(",").map((x) => x.trim()).filter(Boolean);

function table(c: { exported?: string; filter?: string; left_out?: string; secret?: string }): Record<string, ColumnClass> {
  const out: Record<string, ColumnClass> = {};
  for (const cls of ["exported", "filter", "left_out", "secret"] as const) {
    for (const col of list(c[cls] ?? "")) {
      if (out[col]) throw new Error(`export-columns: "${col}" is listed twice in one table`);
      out[col] = cls;
    }
  }
  return out;
}

export const EXPORT_COLUMNS: Record<string, Record<string, ColumnClass>> = {
  posts: table({
    exported: "id, body, created_at, updated_at",
    filter: "workspace_id",
    left_out: "user_id, client_request_id, revision",
  }),
  post_variants: table({
    exported:
      "id, post_id, pending_platform, body, linked, included, thread_position, status, scheduled_at, scheduled_timezone, retry_at, published_at, external_post_id, external_url, created_at, updated_at",
    filter: "workspace_id, connection_id",
    left_out: "attempts_at_schedule",
  }),
  connections: table({
    exported: "platform, account_label, status, created_at, hard_expires_at",
    filter: "id, workspace_id",
    left_out: "user_id, external_account_id, status_reason, scopes, last_check, last_check_at, updated_at",
    secret: "access_token_enc, refresh_token_enc, key_version, token_expires_at",
  }),
  publish_attempts: table({
    exported: "post_variant_id, attempt_number, status, started_at, finished_at, error_code, error_message, external_url",
    filter: "workspace_id",
    // est_cost_micro_usd / cost_basis (migration 0008, M5b): the spend ESTIMATE. Not secret; not exported yet (see docs/export.md).
    left_out: "id, external_post_id, est_cost_micro_usd, cost_basis, created_at",
    secret: "idempotency_key, platform_key",
  }),
  variant_copies: table({
    exported: "post_variant_id, text, copied_at",
    filter: "id, workspace_id",
  }),
  variant_suggestions: table({
    exported: "post_variant_id, source, producer, base_text, suggested_text, suggested_parts, status, created_at, resolved_at",
    filter: "id, workspace_id",
    left_out: "content_hash",
  }),
  users: table({
    exported: "timezone",
    filter: "id, workspace_id",
    left_out: "email, display_name, created_at, updated_at",
    secret: "password_hash, totp_secret_enc, totp_key_version, totp_enabled_at, totp_last_step",
  }),
  // ---- tables the export never reads ----
  workspaces: table({ left_out: "id, name, created_at, updated_at" }),
  alerts: table({
    left_out: "id, workspace_id, post_variant_id, connection_id, kind, channel, status, tries, next_try_at, sent_at, created_at",
    secret: "dedupe_key, last_error",
  }),
  hello_log: table({ left_out: "id, message, created_at" }),
  sessions: table({ left_out: "workspace_id, user_id, expires_at, created_at", secret: "id, token_hash" }),
  recovery_codes: table({ left_out: "id, workspace_id, user_id, used_at, created_at", secret: "code_hash" }),
  login_attempts: table({ left_out: "id, bucket, at", secret: "key_hash" }),
  known_browsers: table({ left_out: "id, workspace_id, user_id, expires_at, created_at", secret: "token_hash" }),
  // S-270 (MCP): the AI tokens and the call log. The export never reads them; only the SHA-256 of a token is stored, and it is classified secret anyway.
  api_tokens: table({ left_out: "id, workspace_id, user_id, name, prefix, scope, created_at, expires_at, last_used_at, revoked_at, revoked_reason", secret: "token_hash" }),
  mcp_calls: table({ left_out: "id, workspace_id, token_id, tool, ok, code, n_created, post_ids, at" }),
  // S-297 (MCP, design 2.7): which posts an AI client made, and the "Suggested by" facts. NOT in the export for now (design Q11 is open; moving a column to
  // `exported` is a decision with a test, and export.ts would have to read it). Nothing here is a credential: `token_id` is a row id.
  post_ai_meta: table({ left_out: "post_id, workspace_id, token_id, client_name, suggested_at, suggested_timezone, note, ai_revision, created_at" }),
  platform_apps: table({
    left_out: "id, workspace_id, platform, client_id, redirect_uri, credential_source, created_at, updated_at",
    secret: "client_secret_enc, key_version",
  }),
  oauth_states: table({
    left_out: "id, workspace_id, user_id, platform, redirect_uri, purpose, expected_account_id, created_at, expires_at",
    secret: "state_hash, code_verifier_enc, key_version",
  }),
  // A generic key/value store can hold anything, so both columns are secret until a key is promised to be harmless.
  settings: table({ left_out: "id, workspace_id, created_at, updated_at", secret: "key, value" }),
  // S-283 (analytics design 4.3, Q12 default): the snapshot counts are NOT in the export for now. Moving a column to `exported` is a decision with a test.
  // Four lines at the END of this block, away from the MCP tables (a different place, so the two branches do not touch adjacent lines).
  post_metric_snapshots: table({ left_out: "id, workspace_id, post_variant_id, slot, status, read_at, likes, replies, reposts, quotes, bookmarks, views, source" }),
  account_snapshots: table({ left_out: "id, workspace_id, connection_id, day, followers, read_at" }),
  analytics_reads: table({ left_out: "id, workspace_id, connection_id, kind, mode, requested_at, finished_at, outcome, http_status, asked, returned, est_micro_usd, price_basis" }),
  analytics_state: table({
    left_out:
      "connection_id, workspace_id, last_ok_at, stop_reason, stop_retry_at, stop_connection_updated_at, chains_day, chains_today, posts_failures, posts_next_try_at, posts_last_outcome, posts_unreadable_streak, posts_unreadable_version, posts_unreadable_retry_at, followers_failures, followers_next_try_at, followers_last_outcome, followers_unreadable_streak, followers_unreadable_version, followers_unreadable_retry_at, updated_at",
  }),
};

/**
 * What is wrong with the classification, given the columns the schema (or the database) really has: `real` maps table -> column names.
 * Empty = fine. Pure, so a test can feed it a schema with one column added and watch it complain.
 */
export function classificationProblems(real: Record<string, string[]>, classes: Record<string, Record<string, ColumnClass>> = EXPORT_COLUMNS): string[] {
  const out: string[] = [];
  for (const [t, cols] of Object.entries(real)) {
    const known = classes[t];
    if (!known) {
      out.push(`table "${t}" is not classified in export-columns.ts (say, for each column: exported, filter, left_out or secret)`);
      continue;
    }
    for (const c of cols) {
      if (!known[c]) out.push(`column "${t}.${c}" is not classified in export-columns.ts`);
      else if (looksLikeCredential(c) && known[c] !== "secret" && !NOT_SECRET_DESPITE_NAME[`${t}.${c}`]) out.push(`column "${t}.${c}" looks like a credential but is classified "${known[c]}"`);
    }
    for (const c of Object.keys(known)) if (!cols.includes(c)) out.push(`export-columns.ts lists "${t}.${c}", which the schema does not have`);
  }
  for (const t of Object.keys(classes)) if (!real[t]) out.push(`export-columns.ts lists table "${t}", which the schema does not have`);
  for (const k of Object.keys(NOT_SECRET_DESPITE_NAME)) {
    const [t, c] = k.split(".");
    if (!real[t]?.includes(c)) out.push(`NOT_SECRET_DESPITE_NAME names "${k}", which does not exist`);
    else if (classes[t]?.[c] === "secret" || classes[t]?.[c] === "exported") out.push(`NOT_SECRET_DESPITE_NAME "${k}" should be left_out or filter, not ${classes[t]?.[c]}`);
  }
  return out;
}

/**
 * Names that LOOK like a credential. A column with such a name must be `secret`, unless it is listed in NOT_SECRET_DESPITE_NAME with the reason.
 * S-157 (S-156 finding 3): added bearer, jwt, auth, otp, pat, pin, salt, signature, private, passphrase. The three short ones (otp, pat, pin)
 * only count as a whole word between underscores (`login_pat`, `pin`, `otp_code`), because as a substring they hit path, pattern, mapping,
 * spinner and so on, and a guard that cries wolf gets switched off. Use looksLikeCredential(), which also skips the harmless words below.
 */
export const SECRET_LOOKING = /token|secret|password|hash|cipher|_enc$|key|session|cookie|totp|recovery|webhook|credential|verifier|state|bearer|jwt|auth|(?:^|_)(?:otp|pat|pin)(?:_|$)|salt|signature|private|passphrase/i;
/** Ordinary words that contain a credential-looking piece (`author` contains `auth`). They are removed from a name before it is judged. */
export const HARMLESS_WORDS = /author(?!i[sz])/gi; // `authorization` / `authorised` are not harmless
export function looksLikeCredential(column: string): boolean {
  return SECRET_LOOKING.test(column.replace(HARMLESS_WORDS, "x"));
}
export const NOT_SECRET_DESPITE_NAME: Record<string, string> = {
  "variant_suggestions.content_hash": "a fingerprint of the suggested text, used to skip duplicates; not a credential and not exported",
  "platform_apps.credential_source": "says where the app's keys came from (a label), holds no key",
  "mcp_calls.token_id": "the id of the AI token a call was made with (a row id, not the token and not its hash); the table is left out of the export",
  "post_ai_meta.token_id": "the id of the AI token that made the draft (a row id, not the token and not its hash); the table is left out of the export",
};
