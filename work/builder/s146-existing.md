# S-146 audit: what the app already has for week view, export and settings (M6)

Task t_2971a611. Read-only audit. Branch `m6-week`, worktree `C:/spectravo/wt-m6`, tip `fa31aab`. No application code, auth, session, CSRF, proxy, security pages, migrations, composer or providers were touched by this card (the only change is this file).

## 0. Read this first: the card says "before implementation", but M6 is already built on this branch

When I opened the worktree, `m6-week` already held the S-146 build (t_8f099279): 7 local commits on main `8c30b6e`. So this audit has two parts: what existed **before** M6 (main `8c30b6e`, the real baseline) and what the M6 commits added (`c20471d..fa31aab`). The implementers of the child cards should treat the "M6 already added" column as existing code to extend or verify, not to rewrite. If the child cards (t_2db4924e, t_7d824229, t_98572a9e, t_eff9683d) assume an empty slate, they must be re-scoped. I did not read those cards' bodies beyond the ids.

Sources read: `shared/phase-plan.md` `### M6`, `work/builder/m4-design.md`, `work/builder/m6-design.md`, `work/builder/s146-brief.md`, `work/builder/s146-report.md` (the NOT DONE list only), and the code named below. Nothing was run (no tsc/vitest/browser) for this card; every statement is from reading code at `fa31aab`.

## 1. The M6 requirement (shared/phase-plan.md, ### M6, lines 141-145)

1. A week view list (no drag-and-drop yet): upcoming, live, failed, each with status and links.
2. Export everything (JSON + CSV); import only if people ask for it.
3. A settings page with only what is needed: timezone, alert channel, connected accounts.
- Done when: a friend understands the week view without any explanation. (A human test by Daksh. No code can prove it. Not met yet: nobody has used it.)

## 2. Coverage table

| Requirement | Before M6 (main 8c30b6e) | M6 added (on m6-week) | Still missing / weak |
|---|---|---|---|
| Week view: upcoming | No week screen. `/` (Posts) lists the 10 most recent posts, one row per post with a chip per platform (`src/app/page.tsx`, `src/lib/post-list-view.ts`, `src/lib/post-view.ts`). No time window. | `/week` "Coming up": scheduled, queued, retrying, publishing, not-sure. Overdue ones stay on the current week. | No per-day grouping inside a week; no calendar grid (both out of scope). |
| Week view: live / failed | Chips on `/` only. | `/week` sections Live, Failed (plain reason), Missed, each with "Open post" and, when live, "See it on <platform>" (https only). Failed/missed from the 60 days before the current week are carried onto it. | `paused` variants are **not shown** (see 4.1). Drafts and cancelled are deliberately left out (a line points to Posts). |
| Week navigation | none | Earlier / This week / Later as plain links, `?week=YYYY-MM-DD`, Monday start in the user's zone, DST tested. | none known |
| Empty states | `/` has `emptyListWords` for the list. | Each of the 4 sections has a teaching empty line; first-ever visit shows 3 numbered steps. | "A friend understands it" is untested with a human. |
| Export JSON | none | `GET /api/export?format=json`, signed-in only, `attachment`, `no-store`, `nosniff`. Posts > variants > attempts / copies / suggestions, accounts, timezone. Version 1. | No import (by design). Loads everything in memory (no streaming). |
| Export CSV | none | `format=csv`: one row per variant, 17 named columns, UTF-8 BOM, CRLF, RFC 4180 quoting, leading apostrophe on cells starting `= + - @ TAB CR`. | The apostrophe changes a text that begins with `-` or `@` (JSON is exact; README says so). |
| Export never leaks secrets | n/a | Every query names its columns; a source test forbids the secret column names in the export code; a Postgres test seeds secret-shaped values and greps JSON and CSV; failure sentences go through `scrub()`. | Not verified by me for this card (not run). |
| Settings: time zone | `users.timezone` (default `UTC`, schema.ts:122) is already read in `compose/load.ts:31` as the composer fallback and `describeVariant` uses `scheduled_timezone`. **No screen to change it.** | `/settings` time-zone `<select>` + `saveTimezoneAction` (session check, `checkTimeZone`, updates only the signed-in user's row). | none known. Existing scheduled posts keep their own `scheduled_timezone` (stated on the page). |
| Settings: alert channel | `configuredChannels()` (`src/lib/alerts.ts:79`) from `.env`; `/` shows an inline "Alerts" card. | `/settings` "Alerts" read-only: names the channel, says when a variable is set but refused, never shows a URL/topic. | Not editable on purpose (a webhook typed into the UI would be a new secret store). The same alert sentence now exists in two places (see 5). |
| Settings: connected accounts | `/` shows only the Bluesky card with the connect form; `/connect/[platform]` for X/LinkedIn. | `/settings` list: every platform gets a row (connected as ..., login stopped, not connected, coming soon) with a link to connect/manage. Login end date for LinkedIn. | The Manage/Reconnect link for X and LinkedIn goes to `/connect/<platform>`, whose Connect button is disabled in this build (B1 not done). Bluesky link goes to `/#connect`. |
| Nav | Write, Posts. Hidden below 1100 px (no nav on a phone). | Week and Settings links; nav wraps onto its own row below 1100 px. | Only 390 px and 1280 px were screenshotted. |

## 3. Pages and routes that exist (`src/app`)

- Pre-M6: `/` (Posts + connect Bluesky + login), `/compose`, `/compose/[id]`, `/posts/[id]` (the only place with Cancel, Schedule again, Post it now, Copy into new post), `/connect/[platform]`, `/api/health`, `/api/hello`, `/api/oauth/[platform]/callback`. Server actions in `actions.ts`, `compose-actions.ts`, `connect/actions.ts`.
- M6 added: `/week` (`week/page.tsx`), `/settings` (`settings/page.tsx`), `settings-actions.ts` (one action), `api/export/route.ts` (one GET), `sv/sv-week.css`.
- Every page is `force-dynamic`, checks `getCurrentUser()` and `redirect("/")` when signed out; the export route returns 401 text instead of redirecting.

## 4. What is missing or open (for the implementers/reviewers)

1. **`paused` posts vanish from `/week`.** `sectionOf("paused")` returns null (asserted in `week-view.test.ts:156`). The status is set by the M5 connection-expiry path (`alerts.ts:221` says "paused, not lost"), so on the combined branch a post waiting on an expired login will appear nowhere on Week. Fix point: `src/lib/week-view.ts#sectionOf` plus the `status in (...)` list in `week-load.ts`. This also needs words in `describeVariant`.
2. **The done-bar is a human test**, not a code one. Nothing on this branch can close it.
3. X/LinkedIn "Manage" link leads to a page whose button is disabled until M5 slice B1.
4. No import (the plan says only if people ask). No export of settings or alert config (correct: secrets).
5. Export is in-memory and unpaginated; week list caps at 300 rows with a visible line.
6. Browser coverage: Chrome only, light theme only, no screen-reader pass (from the S-146 report).
7. **Merge-time items owned by the security branch** (not touched by this card): the new `saveTimezoneAction` and the new `GET /api/export` need one row each in the m8-security-on-m5 CSRF/route table; `sv-shell.tsx` (two nav links) is a shared file.

## 5. Patterns to reuse (so nothing new is invented)

UI
- Page frame: `SvShell` (`src/components/sv/sv-shell.tsx`, `active` = write|posts|week|settings) and `whoIs(email, displayName)`. Hero `section.page-hero > h1.mid` with an `<em>`; cards `section.card.pad.stack-gap` with `h2.sec` and `p.sec-sub`; notices `p.alert.good|bad`; hints `p.note-line`; empty `p.empty`; links `.link-btn`; buttons `.btn .btn-primary|.btn-ghost`.
- Status chip `span.tchip[data-state]`, buddy face `<Face art={artFor(state)}>`, platform icon `<PIcon id>`; colours via `--st-*` tokens in `sv.css`. Row layout `.wk-row` (week) and `.prow` (Posts) are the two existing list styles.
- Styling: add rules in `src/app/sv/sv-week.css`, scoped under `.sv`, not in `sv-pages.css` (shared with the security branch).
- Notices after a save: redirect to `?c=<code>` / `?e=<code>` and map the code in `SETTINGS_NOTICES` (no free text in the URL).

Data and logic
- One status vocabulary: `describeVariant()` (`src/lib/status.ts`) and `platformName()` (`platform-name.ts`). Do not write new state words; add to these.
- Time: `formatInZone`, `resolveLocalTime`, `isValidTimeZone` in `schedule-time.ts`; zone text from `users.timezone`, validated, falling back to `UTC`.
- Split each screen into a pure module (words, grouping: `week-view.ts`, `settings-view.ts`, CSV in `export.ts`) and a thin loader (`week-load.ts`, `loadExport`) so the pure part is unit-tested and the SQL part has a `*.int.test.ts` on `TEST_DATABASE_URL`.
- Every query: `where workspace_id = $1`, **named columns** (never `select *` on `connections`), `left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id` (pending tabs have no connection; platform = `coalesce(c.platform, v.pending_platform)`), newest attempt via `left join lateral (... order by attempt_number desc limit 1)`.
- Free text from a platform (failure sentences) goes through `scrub()` (`alerts.ts:257`); links from a platform are shown only if `https:` (`safeHttpsLink`).
- Server actions: check `getCurrentUser()` first, act on the signed-in user's own row, put the DB work in a `src/lib/*.ts` function (testable) and keep the `"use server"` file thin.
- Env reads for alerts go through `configuredChannels()` / `readAlertConfig()`, never `process.env` directly for the secret itself.

Data model that exists (no migration needed, none added): `users.timezone`; `posts`; `post_variants` (status, scheduled_at, scheduled_timezone, retry_at, published_at, external_url, external_post_id, linked, included, thread_position, pending_platform); `publish_attempts` (newest error sentence); `connections` (platform, account_label, status, status_reason, hard_expires_at; token columns must never be selected); `variant_copies`; `variant_suggestions`; `settings` (key/value per workspace, still unused by M6). Latest migration is `0004_m5_connect.sql`; a new one would be `0005` here, and the security branch also adds migrations (see the `spectravo-branch-merge-and-test-env` skill).

## 6. Out of bounds for the M6 children (unchanged)

Auth, login, sessions, CSRF, the proxy, security pages, migrations, the composer, providers, the OAuth engine. Do not push, merge or switch branches.

## 7. Tests that already exist for M6 (named, not run here)

`week-view.test.ts`, `week-load.int.test.ts`, `export.test.ts` (incl. source guard), `export.int.test.ts` (secret grep, other-workspace isolation), `settings-view.test.ts`, `settings-save.int.test.ts`. The `*.int.test.ts` files need a Postgres (`TEST_DATABASE_URL`).
