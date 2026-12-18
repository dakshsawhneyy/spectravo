# Export: what comes out, what never does, and how it is read

Code: `src/lib/export.ts` (what and how), `src/app/api/export/route.ts` (the one download address).
Tests: `src/lib/export.test.ts` (no database), `src/lib/export.int.test.ts` (real Postgres, planted secrets).

## The address

`GET /api/export?format=json` or `GET /api/export?format=csv[&table=...]`. Signed-in only: the same `getCurrentUser()` check as
every page; without a session the answer is `401` and nothing is read. It is a GET that only reads, so there is no form and no
CSRF token to check (the CSRF code is not touched). The answer is a download (`Content-Disposition: attachment`), never cached
(`Cache-Control: no-store`), and `nosniff`. The file name has the day and the table name, nothing from the data.

| Request | One file with |
|---|---|
| `format=json` | everything, nested: `accounts`, then `posts` > `variants` (each platform's text, status, schedule, link) > `attempts` (publish-attempt summaries), `copies`, `suggestions` |
| `format=csv` (same as `table=posts`) | one row per platform version of each post: texts, status, times, link, number of tries, last error sentence |
| `format=csv&table=schedule` | only versions that have a scheduled or retry time: when, time zone, status |
| `format=csv&table=attempts` | one row per publish try: number, status, start/finish, error code, scrubbed sentence, live link |
| `format=csv&table=accounts` | connected accounts: platform, account name, status, connected date, login end date |

Anything else answers `400` with one plain sentence (`?table=` with JSON, an unknown table, an unknown format).

## What never comes out

Tokens, encrypted columns, key versions, password hashes, sessions, one-time or recovery codes, two-factor data, platform app
keys, OAuth state, alert webhook data, idempotency keys. Enforced three ways:

1. **By construction, with an allow-list.** Every query names its columns (no `select *`, no `table.*`), and only these tables are
   read: `posts`, `post_variants`, `connections` (platform, account name, status, two dates), `publish_attempts`,
   `variant_copies`, `variant_suggestions`, and `users` (the time zone column only). **`src/repo-safety/export-columns.ts` writes down, for
   every column of every table in `schema.ts`, one decision: `exported`, `filter` (read to find rows, never written out),
   `left_out` (harmless, not exported) or `secret`.** `export-columns.test.ts` fails when a table or column exists that nobody
   classified (it compares with `schema.ts`), `export-columns.int.test.ts` does the same against the migrated database, a name that
   looks like a credential (`token`, `secret`, `hash`, `key`, `session`, `totp`, ...) cannot be filed as anything but `secret`
   (two named exceptions with a reason), and every column the queries in `export.ts` name must be `exported` or `filter` and never
   `secret`. So adding a column to any table, for example next month's, breaks the build until someone says what it is.
   Limit: the query check works by name inside the tables of one query, so a name that is `exported` in one table and `secret` in
   another table of the SAME query would pass (none does today).
   The same file is why the spend estimate (`est_cost_micro_usd`, `cost_basis`, migration 0008) is not in the export: it is `left_out`,
   on purpose, until someone decides it should be.
2. **By data.** `export.int.test.ts` plants real-shaped secrets in every secret column the database has (connection token
   ciphertext and plaintext, the app password, the encryption key, a password hash, a session hash, a platform app secret, an OAuth
   state hash and verifier, and, when the security tables exist, two-factor, recovery and known-browser hashes), exports JSON
   and all four CSV tables, and fails if any planted value, any secret-shaped string (JWT, bearer, private key, hash, long blob) or
   any secret-looking column name appears. The planted values are generated at run time; none is written in a fixture.
3. **Platform error sentences** go through the alerts `scrub()` (tokens and webhook addresses become `[hidden]`).

## CSV formula protection

A spreadsheet runs a cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return as a formula. Every CSV cell of every
table goes through `csvCell()`, which puts a leading apostrophe on such a cell (including links, account names and error
sentences). The JSON keeps the text exactly; only the spreadsheet files are defended. Cost: a post that really starts with `-`
or `@` shows an apostrophe in the CSV (the JSON has it exact).

## Memory: streamed, never loaded whole

The download is a `ReadableStream` fed by an async generator (`streamExport`). Per request:

- Posts are read in **keyset pages of 200** (`order by created_at, id`, `where (created_at, id) > last-seen`, `limit 200`).
  The cursor timestamp travels as text so Postgres microseconds survive; many posts with the same `created_at` are told apart
  by `id` (tested with 1,000 rows made in one instant). Publish attempts page the same way on `(post_variant_id, attempt_number)`.
- For each page, the variants, tries, copies and suggestions of just those posts are read with `= any($ids)`, turned into text,
  and handed to the response. The next page is read only when the browser has taken the last chunk (`pull`), so a slow download
  slows the reading and memory stays at about one page. If the browser leaves, the generator is stopped (`cancel`).
- Not bounded, on purpose: the accounts (a handful of rows) and the children of one page of posts.
- A post created after the export started (by the database's clock) is left out, so the file is a clean cut. A row changed
  during the download is read once or not at all, never twice. It is not a single database snapshot (no long transaction is held
  for the length of a download); that is a deliberate trade.
- The first chunk is read before the answer is sent, so a database that is down gives an honest `500`, not an empty file. If a
  later page fails, the connection is cut (the browser shows a failed download) instead of ending a file that looks complete.
  The route logs nothing: a driver error can carry connection details.

## Running the tests

Unit: `npx vitest run src/lib/export.test.ts`. Real database: set `TEST_DATABASE_URL` to a migrated throwaway Postgres and run
`npx vitest run src/lib/export` (the integration file is skipped without it; CI sets it).
