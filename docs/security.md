# Spectravo security notes (what is built, how to check it, how to get out of a lockout)

This file is for the person who runs Spectravo. It says what protects the login, in plain words, with the numbers, and how to
recover when the protection locks **you** out. The code is public: nothing here depends on it being secret.
Report a vulnerability as described in `docs/SECURITY.draft.md` (draft, not yet `SECURITY.md`).

## Login rate limiting

Every sign-in attempt is counted in three buckets (window: the last **15 minutes**) before the password is looked at:

| Bucket | What it counts | Cap |
|---|---|---|
| pair | this email typed from this address | **5** |
| account | this email typed from anywhere | **20** |
| ip | this address, whatever email it types | **30** |
| known | a browser that holds a valid known-browser cookie for the typed email (see below); instead of the three above | **10** |

* A full bucket refuses the next attempt **without checking the password** (so a lockout cannot be used to test passwords, and
  the right password is refused too while locked). The screen says "Too many sign-in attempts. Wait about N minutes".
* A refused attempt is not counted, so hammering a locked login does not make the lock longer. The lock ends when the oldest counted
  attempt is 15 minutes old.
* A correct password forgets that email's pair and account failures.
* Same answer for "no such email" and "wrong password", at the same attempt number, and the password hash is computed either way
  (so the time does not tell them apart). Buckets are keyed by what was typed, never by whether the account exists.
* State lives in the database table `login_attempts` (hashes only: no email and no address in plain text). A restart does not reset it.
  Rows older than an hour are deleted on the next attempt.
* **What it protects, exactly, with and without a proxy** (the numbers are the table above):
  * **With a reverse proxy you control** (`TRUSTED_PROXY_HOPS=1` or more, see below) every visitor has his own address. A stranger typing your
    email fills *his* pair bucket (5 tries from his address); he fills the *account* bucket (20) only when 20 wrong tries arrive from many
    addresses together. You, from your usual address, keep your own 5 tries as long as the account bucket has room.
  * **Without a proxy (the default)** every request has the same address, `unknown`. Then the pair bucket is simply *"this email, typed by
    anybody"*: a stranger who sends **5 wrong guesses at your email** (one every 3 minutes is enough, the attack costs nothing) is refused his
    6th, **and so is your next sign-in from a browser without the known-browser cookie, with the right password**. And 30 wrong guesses at *any*
    emails refuse every such sign-in. **You do not keep 5 tries of your own without a proxy.** The wait ends by itself 15 minutes after the stranger stops.
  * **The known browser** is the answer for your own browsers (next section): it works the same with and without a proxy.
  * **The honest limit, with or without a proxy:** a browser that never signed in (a new device, a cleaned cookie jar) has no known-browser
    cookie and **can be kept out by a stranger for as long as he keeps guessing**. Browsers that are already signed in keep working.
    The ways out are in "Recovery from a lockout" below.

### The known-browser cookie (answer to S-137 F1)

* After every successful sign-in the browser is handed a second cookie, **`spectravo_known`**: 32 random bytes, `HttpOnly`, `SameSite=Lax`,
  path `/`, **`Secure` by the same rule as the session cookie** (https from `APP_BASE_URL` or the proxy), valid **90 days**, renewed (and the old
  one retired) at every sign-in. The database keeps only its SHA-256 (table `known_browsers`), like the session token.
* A sign-in attempt that carries a **valid cookie for the email it types** is counted in its **own** bucket (10 per 15 minutes, keyed by that cookie)
  and is **not** refused by the pair, account or ip buckets, and does not fill them. A stranger cannot fill that bucket: he has no cookie, and it is
  `HttpOnly`. The same rule applies to the password check on the Security page (switching 2FA on or off).
* **It is not a login.** The password is still checked, and so is the 2FA code when 2FA is on. A cookie that is unknown, expired or made for another
  email is ignored (the attempt is counted in the shared buckets, like a new browser's). Wrong tries with the cookie are limited to 10 per 15 minutes.
* It **ends** when you use **Sign out everywhere** on the Security page (every known browser of your account), when the **password hash changes**
  (a database trigger, so a hand-made reset ends them too), after 90 days, or when the browser clears its cookies. An ordinary **Log out keeps it**
  (the browser is still yours).
* A thief who has your browser's cookie jar has the cookie too; it gives him only 10 password tries per 15 minutes for *your* email, and no more.

### The address, and `TRUSTED_PROXY_HOPS`

`X-Forwarded-For` is written by whoever sent the request, so the app **ignores it by default**. Without a proxy in front, all
requests share one address (`unknown`) and the ip bucket works as a **global brake: 30 failed sign-ins per 15 minutes in total**.
If you run Spectravo behind a reverse proxy you control (Caddy, nginx, Traefik), set `TRUSTED_PROXY_HOPS=1` in `.env` (the number of
proxies in front). The address is then the last entry of `X-Forwarded-For`, the one your proxy appended. Your proxy must **append**
the real client address (nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`; Caddy does this by default).
Set it too high and a client can pick its own address; set it to 0 behind a proxy and everybody shares one bucket.
IPv6 addresses count as their `/64`.

**A wrong `TRUSTED_PROXY_HOPS` silently voids the ip bucket** (S-137 F5). If it is 1 or more but the app port can ALSO be reached without
the proxy, a client picks the address it is counted under by writing the header itself, and the ip
bucket stops limiting anything: in the Skeptic's run 60 guesses at 60 different emails all reached the password check. What still holds: the
**account bucket (20 per email)** and, for known browsers, their own bucket. So: the app port must be reachable **only** through your proxy
(the compose file binds it to `127.0.0.1`; keep it that way), and the number must be the number of proxies you really run.

**What the app can and cannot tell you about this** (S-141 R1; the Skeptic ran both cases against the built app). Next.js's own server fills in a missing
`X-Forwarded-For` with the address of the connection before the app sees it, so a request always has at least one entry:
* With `TRUSTED_PROXY_HOPS=1` **there is no warning, ever.** If your proxy does not add `X-Forwarded-For`, every visitor is counted under the
  proxy's own address (one shared bucket), and the log says nothing. Check your proxy configuration; the app cannot see it.
* With `TRUSTED_PROXY_HOPS=2` or more, a request that carries fewer entries than the number says gets the address `unknown`, and the app writes
  one warning to its log (once per start, no addresses in it):
  `login-limit: TRUSTED_PROXY_HOPS is N but a visitor arrived with fewer X-Forwarded-For entries than that`.

**`X-Forwarded-Proto` is trusted by a different rule** (S-137 F6). It is read **whether or not** `TRUSTED_PROXY_HOPS` is set. It decides three
things: the `Secure` flag on the cookies, `Strict-Transport-Security` / `upgrade-insecure-requests`, and the scheme the CSRF check expects
(see "CSRF"). A client that sends `X-Forwarded-Proto: https` to a plain-http app only changes the answer to *its own request*: browsers ignore HSTS over
http, a `Secure` cookie is not sent back over plain http (Chrome makes an exception for localhost), and a page on another site cannot add that header to a cross-site POST (it would need a
CORS preflight, and the app sends no `Access-Control-*` headers, so the browser stops it). So it is harmless, but it is a different trust rule from `X-Forwarded-For`: do not read "hops = 0"
as "forwarded headers are ignored". Behind an https proxy set `APP_BASE_URL=https://your.domain` and the header no longer matters.

### Recovery from a lockout (you are the owner and locked yourself out)

1. **Use a browser you signed in with before** (one that still has the known-browser cookie): it is not refused by the shared buckets. This is
   the answer when a stranger is deliberately keeping new browsers out.
2. **Wait.** The lock ends by itself, at most 15 minutes after the last counted attempt. Nothing is permanent.
3. **Clear the counters now** (on the machine that runs Spectravo, from the folder with `docker-compose.yml`):

   ```sh
   docker compose exec postgres psql -U spectravo -d spectravo -c "truncate login_attempts"
   ```

   This only forgets failed attempts. It does not change your password or any data.
4. If you **forgot the password**: there is no email reset in v1 and no reset command yet. The documented steps are in
   **`docs/recovery.md`** (also for lost 2FA recovery codes). Your posts are not touched by any of this.

## Forgot the password

Not built yet. There is no email service in Spectravo, so there is no "send me a reset link". The planned self-host answer is a command
you run on the machine that hosts it (it needs access to the database, which is the same trust as owning the box). Until then the
only way back in is to change the hash by hand in the database, with a hash made by `hashPassword` in `src/lib/auth.ts`:
the exact steps, and a **proposal** for the smallest `npm run reset-password` command (not built; Daksh decides), are in
**`docs/recovery.md`**.
Changing the hash also ends every known-browser cookie of that account (a database trigger); it does **not** end the sessions, so after a
reset because of a suspected break-in also use "Sign out everywhere" once you are back in (or follow the extra step in `docs/recovery.md`).

## CSRF: every route that can change something

CSRF = a page on another site making your browser change something in Spectravo. Three layers, none the only one:
(1) the session cookie is `SameSite=Lax`, so a browser does not send it on a cross-site POST; (2) Next.js compares `Origin` with
`Host` on every Server Action, **but lets a request with no `Origin` through** and does nothing for plain route handlers;
(3) `src/proxy.ts` (rules in `src/lib/csrf.ts`) runs on every non-read request, actions and route handlers alike (the one exception is `POST /api/mcp`, see "AI access (MCP)" below: that route is outside the proxy and does its own, stricter check), and refuses one that
the browser says is cross-site (`Sec-Fetch-Site`), whose `Origin` is not this app's host (exact match, also the host of `APP_BASE_URL`
and the first `X-Forwarded-Host`), whose `Origin` is `null`, or that carries a cookie but no `Origin`/`Sec-Fetch-Site` at all.
The **scheme** of the `Origin` must be the app's own (S-137 F2): `https` when `APP_BASE_URL` starts with `https://`, or the proxy sent
`X-Forwarded-Proto: https`, or the request arrived over https; otherwise `http`. So `http://app.example` is refused on an https app
(a man in the middle on plain http), and `https://127.0.0.1:3000` on a plain-http app. **Behind an https proxy set
`APP_BASE_URL=https://your.domain`** (nginx does not send `X-Forwarded-Proto` unless told to); without either, every form post is refused
with the word `origin_scheme` in the `X-Spectravo-Refused` header (the answer says in plain words: open the address in `APP_BASE_URL` or fix it).
**One exception, on purpose (S-185 F4):** an `http://` `Origin` is accepted on an https-configured app when it is a loopback address (`localhost`,
`127.0.0.1`, `[::1]`) AND exactly the `Host` the request arrived with AND the request is not https (no `X-Forwarded-Proto: https`). Nobody sits
between a browser and its own loopback, and a page on another site cannot send such an `Origin` (it would have to be this app on this port), so
the owner with a wrong `APP_BASE_URL`, or an SSH tunnel to `localhost:3000`, can still sign in. It does not apply to any other name.
A tool like curl (no cookie, no `Origin`) is let through: it is not a browser holding your session.
Reads (GET/HEAD/OPTIONS) change nothing anywhere in the app (checked by test), so they need no CSRF check, with ONE named exception:
the OAuth callback (`api/oauth/[platform]/callback/route.ts#GET`) is a GET that saves a connection, because the platform redirects the
browser to it. Its protection is the one-time `state` (see its row), and the test names it, so no other GET can become a writer unnoticed.
(One more thing a read does, S-184: a request that carries a valid session cookie moves that session's idle deadline forward, see "Sessions
and the cookie". It is not a change a stranger can cause: it needs the cookie, and a request the proxy refused never gets that far.)
`src/lib/csrf-routes.test.ts` scans the source and **fails when this table and the code disagree**, so a new action cannot be added unlisted.
**What that test can and cannot see (S-185 F2)** — it does not prove the class closed, it makes the common slips fail:
* *Seen:* in every `"use server"` file and every route file (`route.ts`, and also `route.tsx`, `route.js`, `route.jsx`: what Next serves with its default
  `pageExtensions`, checked by a real `next build`, S-199 R2; `route.mjs` and `route.cjs` are read too, as extra cover in case `pageExtensions` is ever
  widened: today Next does not serve them), the exports `export [async] function NAME` and `export const NAME = ...` (arrow functions
  and wrapped handlers included). *Not read, so it fails the build of the test instead of passing:* `export default`, `export { X }`, `export * from`
  and re-exports, a class, and any export of a route file that is neither a method nor Next's route config. A second check **imports** every
  route file and compares what it really exports with what the text scan found.
* *Session check:* an action marked "yes" and every non-GET route handler must contain `const x = await getCurrentUser();` followed by a refusal on
  `x` (`if (!x) ...`, or the `context(x)` form), in code: `void getCurrentUser()`, a bare `await getCurrentUser()` and a comment do not count.
  And every non-GET route handler is **called with no cookie** and must answer 401 or 403 **without having touched the database through `@/lib/db`** (a route that
  writes through `getPool()`/`getDb()` first and checks the session after fails, S-199 R1; other ways to write are listed under *Not seen*); the code before the session check may not mention the database, a job queue or a network call (a test runs both halves over every non-GET route; the one named MCP route has no session, and its pinned form allows nothing at all before the token check).
* *Not seen:* whether the refusal in a Server Action does the right thing (no handler is run for actions: their own tests do that); an action
  or route whose protection is not the session at all (the OAuth callback's one-time `state`: named in the test and checked once); data written by
  a page while it is drawn (a separate, coarser text check for `insert`/`update`/`delete` words); anything outside `src/app`; and, for the
  no-cookie call (S-250 L2, shown by two mutants that passed the full suite): a write that does not go through `getPool()`/`getDb()` of `@/lib/db`
  (a route or helper that opens its own `pg` client), or one scheduled to run after the handler already answered (`setTimeout`), is not recorded by
  that call; the text check only sees such words in the handler's own body, not in a helper it calls.

| Entry | Kind | Changes data | Session check | CSRF |
|---|---|---|---|---|
| `actions.ts#setupAction` | Server Action | creates the first account | no (refuses once an account exists) | covered: proxy + Next Origin check |
| `actions.ts#loginAction` | Server Action | session row, login_attempts | no (rate limited) | covered: proxy + Next Origin check (stops "login CSRF") |
| `actions.ts#logoutAction` | Server Action | deletes the session | uses the cookie sent | covered: proxy + Next Origin check |
| `actions.ts#connectBlueskyAction` | Server Action | saves a connection | yes | covered: proxy + Next Origin check |
| `actions.ts#cancelAction` | Server Action | cancels a scheduled post | yes | covered: proxy + Next Origin check |
| `actions.ts#rescheduleAction` | Server Action | schedules / reschedules | yes | covered: proxy + Next Origin check |
| `actions.ts#postItNowAction` | Server Action | post now | yes | covered: proxy + Next Origin check |
| `posts/[id]/check-actions.ts#markLiveAction` | Server Action | "It is live": settles ONE post whose answer was lost as published, "confirmed by you"; the optional link is kept only if it is a post link of that platform (exact https host, no credentials, a post path) | yes | covered: proxy + Next Origin check |
| `posts/[id]/check-actions.ts#sendAgainAction` | Server Action | "It is not there: send it again": after the platform's waiting time (checked on the server) and an explicit confirm, settles that attempt and queues ONE new try | yes | covered: proxy + Next Origin check |
| `posts/[id]/check-actions.ts#letMeEditAction` | Server Action | "It is not there: let me edit": settles that attempt, the post becomes Failed (nothing is sent) | yes | covered: proxy + Next Origin check |
| `posts/[id]/check-actions.ts#saveEditedTextAction` | Server Action | changes the words of a Failed tab that a person settled by hand (still checked against the freeze rule inside the UPDATE) | yes | covered: proxy + Next Origin check |
| `compose-actions.ts#saveDraftAction` | Server Action | autosave a draft | yes | covered: proxy + Next Origin check |
| `compose-actions.ts#moveDraftAction` | Server Action | schedule / post now from the composer | yes | covered: proxy + Next Origin check |
| `compose-actions.ts#switchSameAction` | Server Action | replaces tab texts | yes | covered: proxy + Next Origin check |
| `compose-actions.ts#discardDraftAction` | Server Action | deletes a draft | yes | covered: proxy + Next Origin check |
| `compose-actions.ts#copyIntoNewPostAction` | Server Action | new draft | yes | covered: proxy + Next Origin check |
| `compose-actions.ts#recordSuggestionAction` | Server Action | suggestion log | yes | covered: proxy + Next Origin check |
| `compose-actions.ts#recordCopyAction` | Server Action | "copied" log | yes | covered: proxy + Next Origin check |
| `compose-actions.ts#resolveSuggestionAction` | Server Action | suggestion status | yes | covered: proxy + Next Origin check |
| `security-actions.ts#startTwoFactorAction` | Server Action | saves a pending 2FA secret (encrypted) | yes | covered: proxy + Next Origin check |
| `security-actions.ts#cancelTwoFactorSetupAction` | Server Action | drops a pending 2FA secret | yes | covered: proxy + Next Origin check |
| `security-actions.ts#confirmTwoFactorAction` | Server Action | switches 2FA on (needs the password), signs out the other browsers | yes | covered: proxy + Next Origin check |
| `security-actions.ts#disableTwoFactorAction` | Server Action | switches 2FA off (needs password and a code), signs out the other browsers | yes | covered: proxy + Next Origin check |
| `security-actions.ts#signOutEverywhereAction` | Server Action | deletes every session and known-browser cookie of the account, this browser's too | yes | covered: proxy + Next Origin check |
| `connect/actions.ts#saveAppKeysAction` | Server Action | saves the person's own X / LinkedIn app keys (the secret encrypted, bound to workspace + platform) | yes | covered: proxy + Next Origin check |
| `connect/actions.ts#acknowledgeCallbackAction` | Server Action | records that the callback address was changed in the platform's portal | yes | covered: proxy + Next Origin check |
| `connect/actions.ts#startOAuthAction` | Server Action | stores a one-time OAuth `state` (and an encrypted PKCE verifier), then redirects to the platform | yes | covered: proxy + Next Origin check; `startOAuth` also checks the page's `Origin` against `APP_BASE_URL` itself (`checkConnectAllowed`) |
| `api/oauth/[platform]/callback/route.ts#GET` | route handler | **saves a connection** (the platform's redirect back, `?code=...&state=...`) | yes (no session: nothing is consumed or saved) | not needed: one-time `state`. It is a GET because the platform redirects the browser here, so the proxy cannot require an `Origin`; a forged callback is stopped by the `state`: random, single-use, bound to this person (user + workspace) and platform, and consumed before anything else happens (design 4d; `src/lib/oauth/callback.ts`) |
| `settings-actions.ts#saveTimezoneAction` | Server Action | saves the signed-in person's time zone (validated `Area/Place` name; their own `users` row only) | yes | covered: proxy + Next Origin check |
| `settings-actions.ts#adoptBrowserTimeZoneAction` | Server Action | first sign-in: takes the browser's time zone once, only while the account still has the default `UTC` and has never saved a zone (same name check as Settings; their own `users` row only; returns true only when it changed the row) | yes (no session: returns false, nothing is read or written) | covered: proxy + Next Origin check |
| `api/export/route.ts#GET` | route handler | nothing (reads the signed-in workspace's posts, schedule, attempts and account labels in pages of 200 rows; the allow-list of columns is `src/repo-safety/export-columns.ts`, see `docs/export.md`) | yes (no session: 401, nothing is read) | not needed: read-only. A cross-site page cannot read the answer (`SameSite=Lax` cookie, `Content-Disposition: attachment`, `nosniff`, `no-store`, no CORS header), and a forced top-level download lands on the person's own machine |
| `mcp-actions.ts#createMcpTokenAction` | Server Action | makes an AI token (`spv_...`, only its SHA-256 is stored, shown once in the result); needs the password AND the current 2FA code when 2FA is on; at most 5 live tokens | yes | covered: proxy + Next Origin check |
| `mcp-actions.ts#revokeMcpTokenAction` | Server Action | revokes one of the signed-in person's AI tokens (needs only the session: it only removes access) | yes | covered: proxy + Next Origin check |
| `mcp-actions.ts#revokeAllMcpTokensAction` | Server Action | revokes every AI token of the signed-in person (needs only the session) | yes | covered: proxy + Next Origin check |
| `api/mcp/route.ts#POST` | route handler | **one call-log row (`mcp_calls`: token id, method or tool name, ok/error word, time, post ids, number of drafts made; no text, no token) per accepted call; the protocol handshake, `ping` and six tools (slice M2, S-297): `list_accounts`, `list_posts`, `get_post_status` (read) and `create_drafts`, `update_draft`, `discard_draft` (a token with the draft scope only). They write drafts (`posts`, tabs that stay `draft`, `post_ai_meta`) and never schedule, publish, cancel, retry, connect an account or read a secret** | **no session; a bearer token instead** (`authenticateMcp`: `Authorization: Bearer spv_...` only, SHA-256 lookup, no cookie read, no `getCurrentUser()`) | covered: the route itself (it is OUTSIDE the proxy, on purpose: see "AI access (MCP)" below): it answers 403 to any request that carries an `Origin`, a `Cookie` or a `Sec-Fetch-Site` header, even with a valid token, and runs the Host allow-list first |
| `api/health/route.ts#GET` | route handler | nothing (reads `select 1`) | no (public by design) | not needed: read-only |

The only settings write is the time zone (`saveTimezoneAction`; alert channels are environment variables, so there is no route for them).
The connect page and the OAuth callback (M5) and the export download (M6) are in the table above; any new action or route must be added to
it or the test fails.

**Finding F1 (S-136), closed by S-184: `/api/hello` is deleted.** It was the M1 smoke test: `POST` queued a "hello" job (one `hello_log` row
each) and `GET` listed the last five, with no session check, so on a public server it was an open write path (it could not hurt posts or tokens).
The only callers were `scripts/smoke.sh` and the CI compose-smoke job, which are `curl`s with no session, so "require the session" would have
broken them for no gain. Removed instead; the smoke test now checks `/api/health` and that the worker container is healthy. The rule that keeps
it from coming back is in `src/lib/csrf-routes.test.ts`: every route handler that is not a `GET` must check the session (as described above), is called
with no cookie in the test and must answer 401/403, and the only
route handlers without a session check are the public health check, the OAuth callback and (S-270) `POST /api/mcp`, which has a bearer token instead of a session and whose first statement must check it. (Left in place, unused: the worker's `hello` queue
handler and the empty `hello_log` table; removing them needs a migration and is a separate decision.)

## Host allow-list (DNS rebinding)

Spectravo is meant to be reached on your own machine (`http://localhost:3000`, or through an SSH tunnel to it) or at the one address you set in
`APP_BASE_URL`. A web page on another site cannot normally talk to it. **DNS rebinding** is the way round that: the attacker's own domain first
answers with his server (so you load his page), then, a moment later, with `127.0.0.1`. Your browser now lets the page's scripts call "its own
site", which is your Spectravo; the cookie, `SameSite` and the CSRF check (`Origin` against `Host`: both say the attacker's name) see nothing wrong.
What cannot be faked is the `Host` header: a page's script is not allowed to set it. So `src/proxy.ts` first checks it, for **every** request
(reads too: the attacker reads your pages with plain GETs), and answers a Host it does not know with a plain **400** page
(`Spectravo does not answer to this address.`, header `X-Spectravo-Refused: host_not_allowed`) before anything else runs.
The one route outside the proxy, `POST /api/mcp`, runs **the same check itself as its very first step** (same rules, same 400 page, same header; S-289).

**Every accepted form** (everything else is refused; names are compared whole and in lower case, never "ends with"):

| # | Form | Example | Notes |
|---|---|---|---|
| 1 | The host of `APP_BASE_URL`, with its port | `APP_BASE_URL=https://spectravo.example.com` accepts `spectravo.example.com` and `spectravo.example.com:443`; `APP_BASE_URL=http://spectravo.example.com:8080` accepts `spectravo.example.com:8080` only | the default port may be written or left out; any other port is refused |
| 2 | `localhost`, `127.0.0.1` or `[::1]` **with an explicit port** that is one of: the port the server listens on (`PORT`; Next.js sets it itself, the Docker image sets 3000), `SPECTRAVO_PORT` (the host port in the compose file's `.env`), or a port that `APP_BASE_URL` writes out (`http://localhost:8080`; the 443 an https URL implies is the public address's port and does not count); with none of them set, 3000 | `http://localhost:3000`, `http://127.0.0.1:3000`, an SSH tunnel `ssh -L 3000:127.0.0.1:3000 you@server` | this is the way in that **cannot** be broken by a wrong `APP_BASE_URL`. A tunnel to another local port (`-L 8080:...`) shows `localhost:8080`: use 3000 on your side, or set `SPECTRAVO_PORT=8080`. `SPECTRAVO_PORT` can be given in `.env` or in your shell (`SPECTRAVO_PORT=3001 docker compose up -d`): the compose file hands the same number to the port mapping and to the web container (the shell value wins over `.env` in both places), so the app and the mapping never disagree. The refusal page offers only that port (the one it knows is published); with no `SPECTRAVO_PORT` set at all (not started through the compose file) it names no number, because the port inside a container is not necessarily one you can reach |
| 3 | Behind **your own reverse proxy**, `TRUSTED_PROXY_HOPS=1` or more: the **last** `X-Forwarded-Host` entry (the one your proxy wrote), when it is the host of `APP_BASE_URL` (form 1), **and** the request looks as if it came through that proxy: its `Host` is the proxy's own upstream name for the app (one word such as `web`, or an IP address such as `127.0.0.1` / `172.18.0.2`, never a dotted domain), and `X-Forwarded-For` has at least as many entries as hops (the rule the sign-in limit uses) | nginx with the default `Host` (its upstream name, `web:3000` or `127.0.0.1:3000`) and `proxy_set_header X-Forwarded-Host $host;` | without `TRUSTED_PROXY_HOPS` the header is **ignored**: the page doing the rebinding can set it (it is not a forbidden header name), so believing it would undo the whole check. With it, a page doing the rebinding still cannot get in: its own dotted name is in `Host` and it cannot change that (S-185 F6). The app **cannot see who opened the connection**, so this is not proof of a hop: **the app's port must be reachable only through your proxy** (the compose file publishes `127.0.0.1` only; do not publish it on other addresses). Caddy and nginx with `proxy_set_header Host $host;` pass the real Host and need only form 1. A proxy that sends a dotted internal name as `Host` (`spectravo.internal`) is refused: pass the public `Host` through, or give the upstream a one-word name |

Refused, on purpose: any other name or port; `localhost.` and `app.example.com.` (a trailing dot); `a@localhost:3000` (user info); a list of hosts;
an empty port (`localhost:`) or a leading zero; a name that is not plain ASCII (write the `xn--` form in `APP_BASE_URL`); `127.0.0.2`,
`0.0.0.0`, `[::]`, other IP forms; bare `localhost` (port 80) unless `APP_BASE_URL` says so; and a request with no `Host` at all. Nothing from the
request is repeated in the answer.

**If you locked yourself out** (a typo in `APP_BASE_URL`, a new domain not set yet): open `http://localhost:3000` (or `127.0.0.1:3000`; use your
`SPECTRAVO_PORT` if you changed it; on the machine itself or through an SSH tunnel). That form never depends on `APP_BASE_URL`, so the page that
shows the 400 can always be left. **Signing in there works too, also when `APP_BASE_URL` starts with `https://`** (S-185 F4): the form's
`Origin` is `http://localhost:<port>`, and the scheme rule below accepts that one case (the `Origin` is exactly the loopback `Host` the request came
to, and nothing says the request is https). A public name over plain http stays refused. Tested with requests carrying the headers a browser sends, not in a real browser: a browser that does
not store a `Secure` cookie on `http://localhost` (Safari is known for this; **not tested here**, UNKNOWN) would show the login page again after
signing in: there, fix `APP_BASE_URL` first. Then fix `APP_BASE_URL` in `.env` and restart (`docker compose up -d`). The 400 page itself names the
setting and the local address.
`APP_BASE_URL` also decides where links in alerts and the connect pages point, so it has to be right anyway.

What this does **not** do: it is not a login, it does not stop someone who can already send requests with any Host they like (that is a
person on your network, who still has to get through the sign-in and its limits), and it does not replace the CSRF check or the cookie flags.
It closes one door: a web page you visit that tries to use your browser as a bridge to a local-only Spectravo.

## Sessions and the cookie

* **Rotation (fixation):** every sign-in (and the first-account setup) creates a brand-new random 32-byte token. The session cookie the
  browser sent along is never "upgraded": its row is deleted in the same transaction, so a cookie value planted by an attacker before
  login is useless afterwards. Expired rows are swept at the same time. Other browsers' sessions of the same person stay valid.
* **Cookie `spectravo_session`:** `HttpOnly` (scripts on the page cannot read it), `SameSite=Lax` (not sent on cross-site POSTs; Lax rather
  than Strict so a link in an alert still opens you signed in), path `/`, 30 days. **`Secure`** is set when the app is served over https:
  `APP_BASE_URL` starts with `https://`, or the proxy sends `X-Forwarded-Proto: https`. Over plain `http://localhost` it is off (it would
  not work otherwise). Behind an https proxy, set `APP_BASE_URL=https://your.domain` so the flag never depends on a header.
* **Two limits (S-184):** a session ends **30 days after sign-in at the latest** (the absolute limit, however busy it is), **and** after
  **`SESSION_IDLE_DAYS` days without being used** (the idle limit, default **14**, a whole number of days in `.env`; anything else means 14;
  30 or more means "no idle limit in effect", the 30-day limit comes first). The idle limit **slides**: every request that carries a valid
  session cookie moves the idle deadline to "now + `SESSION_IDLE_DAYS`", never past the 30-day end. So a browser you use every week stays
  signed in for the 30 days; one you leave alone for 14 days must sign in again. What does **not** extend a session: a missing, unknown or
  already ended cookie; a request the proxy refused (wrong `Host`, cross-site); the sign-in itself starts a new session, it does not extend an
  old one. **No new column**: the row's `expires_at` is the idle deadline (it moves), `created_at` is the start of the 30 days. Sessions that
  already existed when this was installed keep their old end (30 days after their sign-in) until their next use, which then applies the idle limit.
* **Storage:** the database keeps only the SHA-256 of the token. A copy of the database cannot sign anyone in.
* **Logout** deletes the session row on the server, so a copied cookie value stops working at once (not only the browser's copy).
* **Sign out everywhere** (button on `/security`, a Server Action covered by the CSRF check like every other): in one transaction it deletes **every**
  session of the account (this browser's too) and every known-browser cookie of the account, and removes both cookies from this browser. Every
  browser then signs in again with the password (and the 2FA code). No password is asked: it only makes the account safer. Switching 2FA on or off
  does the same for every *other* session and keeps the browser you are in (see "Two-factor sign-in").

## Security headers (production build)

Set by `next.config.ts` (fixed values) and `src/proxy.ts` (per request); `npm run check:built-app` builds the real app, starts it and reads
the headers off the wire in CI.

| Header | Value | Why |
|---|---|---|
| `Content-Security-Policy` | `default-src 'self'`; `script-src 'self' 'nonce-<fresh per request>' 'strict-dynamic'`; `style-src 'self' 'nonce-…'`; `style-src-attr 'unsafe-inline'`; `img-src 'self' data: blob:`; `font-src 'self'`; `connect-src 'self'`; `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`; `frame-ancestors 'none'` (+ `upgrade-insecure-requests` over https) | An injected `<script>` has no nonce and does not run. The one loosening: `style="…"` attributes (React inline styles in our screens) cannot carry a nonce, so only the attribute form is open; an injected `<style>` block is still refused. `'unsafe-eval'` only in `next dev`. |
| `Strict-Transport-Security` | `max-age=15552000` (180 days), **only on https requests** | Browsers ignore it over http and the RFC says do not send it. No `includeSubDomains` / `preload`: those are decisions for the owner of the whole domain. Https is detected from `APP_BASE_URL` or `X-Forwarded-Proto`. |
| `X-Content-Type-Options` | `nosniff` | no guessing file types |
| `X-Frame-Options` / `frame-ancestors` | `DENY` / `'none'` | nobody can frame the app (clickjacking on "Post now") |
| `Referrer-Policy` | `no-referrer` | an OAuth callback URL carries `code` and `state` |
| `Permissions-Policy` | camera, microphone, geolocation, payment, usb all off | nothing here needs them |
| `Cache-Control: no-store` | on `/connect/*` and the OAuth callback | a code or token page is never cached |

Because the nonce must be new for every page view, **every page is rendered per request** (`export const dynamic = "force-dynamic"` in
`src/app/layout.tsx`) and Spectravo has its own `src/app/not-found.tsx` (Next's built-in 404 page has an un-nonced inline `<style>`).
A reverse proxy in front may add headers of its own; if it also sends a CSP, the browser applies both (the stricter wins).

## Dependency audit

Checked 16 Dec 2026 on branch `m8-security` (lockfile as on `main` 0252f84, 756 packages):

| Tool | Result |
|---|---|
| `npm run check:audit` (`npm audit --omit=dev`, the CI gate) | **0 vulnerabilities**, gate PASS |
| `npm audit` (all dependencies, dev included) | 0 vulnerabilities |
| `osv-scanner` 2.x (`ghcr.io/google/osv-scanner`, the OSV database), `package-lock.json` | **0 critical, 0 high, 1 medium, 0 low**: `GHSA-67mh-4wv8-2f99`, `esbuild 0.18.20` (CVSS 5.3) |

The one OSV finding is **dev-only and not exploitable here**: it comes in through `drizzle-kit` -> `@esbuild-kit/core-utils` -> `esbuild 0.18.20`, a
build-time tool that is not in the shipped app, and the advisory is about esbuild's **dev server** (`esbuild --serve`), which Spectravo never starts
(`scripts/build-worker.mjs` uses esbuild's build API, from the separate top-level `esbuild 0.28`). No exception was written, because the gate does not
fail on it (medium, dev). It goes away when `drizzle-kit` drops the old `@esbuild-kit` packages; Dependabot (weekly) will offer that.

**Plan for a HIGH or CRITICAL advisory:**

1. In a shipped dependency, CI fails (`audit` job). Update the package (or the one that depends on it) in the same pull request.
2. No fix yet, or it does not affect how Spectravo uses the package: a row in `docs/security-exceptions.md` with the advisory id, a real reason and an expiry of at most 90 days.
   When the date passes the build fails again until someone looks. **No exception has been added by this work** (the table is still empty).
3. In a dev-only dependency the gate does not fail (it is not in the app), but it is still read: run the OSV scan below and treat a high/critical there as a
   to-do for the next Dependabot round, written in the pull request.

Run the OSV scan yourself (needs Docker; nothing is installed, the lockfile is mounted read-only):

```sh
docker run --name osv-scan -v "$PWD/package-lock.json:/work/package-lock.json:ro" ghcr.io/google/osv-scanner:latest scan source -L /work/package-lock.json
docker rm osv-scan
```

## Secrets: encryption binding and "never logged" (re-verified 16 Dec 2026, after M3-M4)

* **Encrypted at rest, bound to row and column.** Platform tokens are AES-256-GCM with the AAD `connection:<row id>:access` / `:refresh`
  (`src/lib/connections.ts`, the only code that calls `encrypt`/`decrypt` on tokens). Tests against a real database
  (`src/lib/secrets-reverify.int.test.ts`) check: no plaintext token anywhere in the row; a ciphertext moved to another row, or from the access
  column to the refresh column, or decrypted with no context, a wrong context or a wrong key version, does not decrypt; one flipped bit is detected;
  every `encrypt`/`decrypt` call site in the shipped code passes a context.
* **Never logged.** Every `console.*` call in shipped code is listed with its reason in `src/repo-safety/log-scan.test.ts`; a new one fails the test
  until it is reviewed. Real flows with fake credentials (connect with wrong/right passwords, publishing, platform errors that echo our tokens, a token
  refresh, a lost answer, alerts, sign-in, lockout, session, logout) run with all output captured, and then **every table of the database**, the alert
  bodies and the connect redirects are searched for every secret of the run (app password, tokens, session token, Spectravo password, `ENCRYPTION_KEY`,
  database password, webhook token). The database driver's errors were checked to carry no credentials, because two places print a whole error object.
* **Found and fixed:** the platform's own error text (up to 200 characters, quoted so the person sees *why* a post was refused) was stored unscrubbed in
  `publish_attempts.error_message`. A platform answer that echoes a token we sent would have put the token in the database, on the post page and in alerts.
  It is now scrubbed of token, Bearer and webhook shapes first (the same scrub the alerts use).

## Two-factor sign-in (optional, off by default)

Open **Security** in the top bar (`/security`) and switch it on. Nothing changes for you until you do.

1. **Turn on:** the page shows a setup key (this is the only time it is shown in plain text). Add it to an authenticator app (1Password, Authy,
   Google Authenticator, ...) with "enter a setup key". There is no QR code (that would need an extra library); the page also has an `otpauth://` link
   that opens apps on the same device.
2. **Confirm:** type your password and the 6-digit code the app shows. Only then is 2FA on, and you are shown **10 recovery codes, once**. Save them.
3. **Signing in** then needs the password **and** the code (the sign-in form has an optional "2FA code" box; if you leave it empty for an account with
   2FA you are told so, after the password was right). A **recovery code** works instead of the code, once each.
4. **Turn off:** password and a code (or a recovery code) on the same page.

What is built, and what protects it:

* RFC 6238 (HMAC-SHA1, 6 digits, 30 seconds) written with `node:crypto`, no new dependency; tested against the RFC 4226 and RFC 6238 published vectors.
  A code from the step before or after is accepted (a clock a little off). **A code works once** (the step of the last accepted code is remembered, and
  two sign-ins with the same code at the same moment cannot both win).
* The secret is **AES-256-GCM encrypted, bound to its own row and column** (`user:<id>:totp_secret`), the same rule as the platform tokens; moved to another
  user or column it does not decrypt, and then sign-in refuses (it does not let anyone in). It is never logged and never shown again after setup.
* Recovery codes carry 80 random bits; only their SHA-256 is stored; each is used up by the statement that accepts it.
* Wrong codes are counted in the **same three buckets as wrong passwords** (also at the "turn off" form), so codes cannot be guessed for free.
* Switching 2FA on or off needs the password again, so a stolen browser session alone cannot lock you out with its own authenticator or switch it off.
* **Switching 2FA on or off signs out every other browser** (every other session of your account, in the same database transaction; the browser you
  did it in stays signed in). Turning 2FA on after a suspected break-in therefore also ends a session somebody stole earlier. It does **not** end **AI tokens**
  (`/api/mcp`, see "AI access (MCP)" below; S-289, Skeptic S-271 L6): after a suspected break-in use **"Sign out everywhere"** (it revokes every AI token too)
  or revoke the AI tokens by themselves. Whether switching 2FA should end them is still an open question for the owner (design question Q3, rev2 I1).
  Abandoning a setup you never confirmed signs nobody out.
* "Your password is right, this account also needs a code" is said only after a **correct** password; an email that does not exist still gets the
  ordinary "do not match".

**Lost phone and lost recovery codes:** the sign-in cannot be completed from the browser. On the box, switch it off for your account (this forgets the
secret and the codes; you can set it up again afterwards):

```sh
docker compose exec postgres psql -U spectravo -d spectravo -c "update users set totp_secret_enc = null, totp_key_version = null, totp_enabled_at = null, totp_last_step = null where email = 'you@example.com'"
docker compose exec postgres psql -U spectravo -d spectravo -c "delete from recovery_codes where user_id in (select id from users where email = 'you@example.com')"
```

Not built: a QR code, "remember this device" in the sense of skipping the 2FA code (the known-browser cookie only changes which sign-in limit counts an attempt, never the password or the code), WebAuthn/passkeys, and 2FA that is on by default for a hosted plan (the checklist says "ideally on by default
for the hosted plan"; hosted mode is out of scope here).

## AI access (MCP): what exists today (slices M1, S-270, and M2, S-297)

`POST /api/mcp` is the door for an AI client (Claude Code, Cursor) that the owner has given a token. **It answers the protocol handshake, `ping` and the six tools of the next bullet.** The design is `work/builder/mcp-design.md`; the Settings screen, the note above the composer and `docs/mcp.md` come in later slices. This section says only what the code does now.

* **After this slice nobody can get a token without writing SQL.** The three Server Actions exist (`createMcpTokenAction`, `revokeMcpTokenAction`, `revokeAllMcpTokensAction`, in `src/app/mcp-actions.ts`) and are tested, but **no page imports them**, so they are not in the built app's Server Action manifest (checked in the built app: no entry from that file) and nobody can call them over HTTP. The Settings screen, in a later slice, adds the buttons; until then `/api/mcp` can only be exercised with a row inserted into `api_tokens` by hand (the tests do that through the library).
* **The token** is `spv_` + 32 random bytes (47 characters), made on request by `createMcpTokenAction` (once it has a button, see above), which needs the signed-in owner, **the password again, and the current 2FA code when 2FA is on** (a wrong one is counted in the same sign-in buckets). It is shown **once**, in the action's result, never in a URL or a log. The database keeps only its **SHA-256** (a copy of the database cannot be used to call the route) and the first 8 characters for the list. Every token expires (30, 90 or 365 days, default 90), there are at most **5 live** at once, and tokens are never deleted, only revoked.
* **A token stops working** at the very next call (no cache) when the owner revokes it, when it expires, on **"Sign out everywhere"** (one statement in the same transaction, reason `signed_out_everywhere`), and on **any change of the stored password hash** (a database trigger, migration 0010, reason `password_changed`; the same shape as the known-browser trigger of 0007). Revoking needs only the session: it only removes access.
* **Who may call.** `Authorization: Bearer <token>` is the only credential: no token in a URL or query string, no cookie (the route never calls `getCurrentUser()` and never reads or sets a cookie). A request that carries an `Origin`, a `Cookie` or a `Sec-Fetch-Site` header is answered **403 even with a valid token** (a browser must never be able to use this door); `Sec-Fetch-Mode/Dest/User` are ignored, because Node's own `fetch` sends `Sec-Fetch-Mode: cors`. An unknown, revoked, expired, ended-by-password and malformed token all get the **same** 401 (same status, headers and body). The route has no CORS headers and exports only `POST`: Next.js answers `GET`, `HEAD`, `PUT`, `PATCH` and `DELETE` with 405, and `OPTIONS` with a bare **204** and `Allow: OPTIONS, POST` (no token needed and no CORS header, because the route is not called for it; it carries no information and lets no browser page call the route; checked on the built server by `npm run check:built-app`). **This route is outside `src/proxy.ts`'s matcher** (an exact exception, `api/mcp$`, pinned by `src/lib/csrf.test.ts`; the proxy's CSP and HSTS headers are therefore not added to its answers, which are JSON with `nosniff` and `no-store`), because a request that goes through the proxy is not handed to a route until its whole body has arrived (see the next point). The two jobs the route needs from the proxy it does itself: **the Host allow-list as its first step** (the same rules and the same plain 400 page as everywhere, see "Host allow-list" above; a missing Host is refused too), and the browser-header rule above, which is stricter than the proxy's CSRF check. A `Next-Action` header on a POST to this path reaches no Server Action: the route answers it like any other request (401 without a token); `npm run check:built-app` tries it with a real action id.
* **Order of the checks** (cheapest first): the Host allow-list; the header rules, no database; token lookup (one indexed query); only then does the route read the body, through a counter that stops at **256 KB** (a bigger `Content-Length` is answered 413 without a database query). JSON-RPC batches and the never-ending `subscriptions/listen` stream are refused; every answer is one body.
* **What is true about the body, and what is not** (S-289, the Skeptic's finding F1 in S-271). Next.js 16.4.6 does **not** hand a request to a route until its whole body has arrived, **if the request went through the proxy**: it copies the body for the proxy, buffers up to 10 MB of it and waits for its end. So for every other route of the app (also `POST /api/health` and a path that does not exist) a slow or large body is received in full before the app can say anything, and 60 parallel 9.5 MB unauthenticated bodies measurably raised the server's memory (the Skeptic saw +409 MB for 60 parallel unauthenticated 9.5 MB bodies; the same probe on the fixed build (S-289): **`POST /api/health` +541 MB (through the proxy), `POST /api/mcp` +10 MB**, all 60 answered 401 at once); **that is how the framework works and this app does not change it** (`experimental.proxyClientMaxBodySize` lowers the buffer but not the wait, and changing it would change what every other page accepts: not done here). For `/api/mcp` it is closed by taking the route out of the proxy: the route is called as soon as the headers are in, the 401 / 400 / 403 and the 413 for a too-large `Content-Length` are sent **without waiting for the body**, and **the route itself never asks for a byte of the body of a caller whose token it has not checked**. `npm run check:built-app` proves it on the real built server with a slow body. **What it does not do:** Node still receives the bytes a client chooses to keep sending on the connection (a client can still hold a connection open); the route just does not read or keep them, and the 256 KB counter bounds what a *valid* token's call can make it parse. Callers without a valid token are not counted or limited by this route (a flood of them costs one header check and one query each; the Skeptic measured this as general load, not pool starvation).
* **Caps** (code constants in `src/lib/mcp/limits.ts`, not environment variables): per token, 60 read calls and 10 write calls per minute, 100 new drafts per 24 hours (counted per token; the draft tools use the last two), at most 2 write calls running at once, texts of at most 3,000 characters (1,000 for a text that goes to the X rules), 30,000 per call. Each accepted call is one transaction that first locks the token's row, so parallel calls cannot pass a cap. A call a cap refuses is answered 429 with `Retry-After` and **writes nothing, not even a log row**.
* **The call log** (`mcp_calls`): one row per accepted call: token id, the method or tool name (stored only if it has the plain shape of a name, else `unknown`), ok or not, a short code word, time. **No text, no token, no header value.** Rows older than 90 days are deleted by the next call of the same workspace (500 at a time, `skip locked`). The table is classified `left_out` in the export and the token hash `secret`.
* **Never logged.** `src/lib/mcp/**` and the route contain no `console.*`; the SDK's logger is switched off; answers repeat no header or body value **except the JSON-RPC `id`** the client sent (a string or a number; the protocol requires it to come back; a very long one comes back whole, JSON-escaped, in a `nosniff` answer, and only to a caller who has passed the header rules); a database or internal error is a fixed sentence. `src/lib/mcp/route.int.test.ts` captures `console`, stdout and stderr across every kind of call and searches them, every answer and every row for the token.
* **The tools (slice M2, S-297).** Six, in a fixed list (`src/lib/mcp/tools/index.ts`; a test pins the names). A token's scope decides which exist for it: `read` sees `list_accounts`, `list_posts`, `get_post_status`; `read_draft` also sees `create_drafts`, `update_draft`, `discard_draft`. **There is no scope and no tool that schedules, posts, reschedules, cancels, retries, connects an account, creates or lists tokens, or reads a secret.** An AI writes drafts; the owner opens the link and presses Schedule himself.
  * **Enforced by structure, not by a prompt.** `src/repo-safety/mcp-boundary.test.ts` walks the whole import graph from the MCP code and fails if `move-to-scheduled`, the queue, the scheduler, `post-view`, `check-by-hand`, `connection-resume`, `connections`, `crypto`, `platform-apps`, `auth`, the worker or any Server Action module can be reached. The provider modules are reachable through three named edges (the helpers `drafts.ts` and `alerts.ts` reuse) and are never **called**: `src/lib/mcp/cannot-publish.int.test.ts` runs every tool with every scope and hostile input against spied providers, `providerFetch` and `fetch` and finds no call, no scheduled or publishing tab, no queued job, no publish attempt and no changed post.
  * **The write path** (`src/lib/mcp/draft-write.ts`) is its own, not `saveDraft()`: one transaction per call (the token's row is locked, the daily cap is counted inside it, a throw undoes the draft, its `post_ai_meta` row and the log row together). `create_drafts` derives the post's request id from the token and the AI's `request_id` (an AI request can never name a composer draft); a repeated id is a **replay** only for an untouched draft of that token with the same content, otherwise it is refused and nothing is rewritten. `update_draft` and `discard_draft` are one guarded statement each, after the post row is locked: the revision the AI saw, a `post_ai_meta` row for the post, `posts.revision = post_ai_meta.ai_revision` (the owner has not saved since) and no tab other than `draft` (nor, for a discard, any publish attempt). A Schedule press does not move the revision; the "no tab but draft" condition is what stops an AI write after it.
  * **Before the transaction, with no lock held:** size limits (20 items, 3,000 characters a text, 1,000 for a text that goes to X, 30,000 a call), then the platform rules, only for the included Bluesky, X and LinkedIn tabs (never for Threads, which is refused, nor an excluded tab), under a 500 ms budget checked between items. A call over its write cap or with two already running is refused before any rule runs.
  * **What a read tool never returns:** a connection's token, key version, scope text or external id; a publish attempt's `error_message` (free text a platform can fill: it is not even selected, a failed post says the app's own sentence); anything of another workspace.
* **Not built yet:** the Settings screen, the note above the composer, `docs/mcp.md`. There is **no tool that schedules, posts or deletes a real post**, and there will not be one in v1.
