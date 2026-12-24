# Spectravo

**Free. Light. Honest.** The idea: write once, post everywhere. Posting to Bluesky works today; X and LinkedIn are in progress; Threads, Instagram and YouTube are not in the first release (v0.1), which isn't out yet. Run it yourself with one command.

> **Status: early, built in public.** Posting to Bluesky works: you can schedule a post, and it is published by the
> worker with retries and alerts. The composer (one text, a version per platform) is on the main branch; X and LinkedIn are in progress.
> Failed sign-ins are rate limited (see [docs/security.md](docs/security.md)); optional two-factor sign-in is built (off by default); a password reset is not, so keep it on your own machine.

## Run it

You need Docker with Compose 2.24 or newer, plus `curl` (and `git`, which the one-line install uses to download Spectravo). No Node, no manual key step.

```bash
curl -fsSL https://raw.githubusercontent.com/dakshsawhneyy/spectravo/main/install.sh | sh
```

**On Windows, run it inside Ubuntu (WSL2), in your Linux home folder (`cd ~` first), not in PowerShell or Git Bash.**
Step by step for Windows, macOS and Linux, what you should see, how long it takes and every known limit: **[docs/install.md](docs/install.md)**.

**Where it has been tested (22 Dec 2026, one PC):** Windows 11 + WSL2 + Ubuntu with Docker Engine 29.1.3 and Compose 2.40.3
inside Ubuntu, from Ubuntu's own packages (`docker.io` and `docker-compose-v2`). That is the only setup that has been run end to end.
Docker from Docker's own apt repository (`docker-ce`) is **untested**. **Untested:** Docker Desktop (Windows or Mac), macOS,
Linux on a plain machine, Linux on 64-bit ARM (arm64, e.g. a Raspberry Pi with a 64-bit system). **Not supported:** PowerShell, cmd and Git Bash (no Windows-native installer exists).
A first install took 19 to 65 seconds there once Docker's base images were downloaded (118 seconds to build from nothing); a slower
computer, or the first download of the base images, takes longer (not measured): plan for a few minutes.

It checks Docker, downloads Spectravo into `./spectravo`, creates `.env` with a fresh random `ENCRYPTION_KEY` (never
printed, never overwritten), starts everything, waits until it is healthy, and then tells you to open
<http://127.0.0.1:3000> (it also sets `APP_BASE_URL` to that address in `.env`). It is safe to run twice.
**Back up `.env`**: if you lose the key, saved account tokens cannot be decrypted (you would reconnect your accounts).
If Docker is missing or stopped, or the port is taken (by a program on Linux or, in WSL, on Windows), it stops before starting anything and says what to do for your computer.

- **Port 3000 busy?** Run it again from the folder it printed, with another port:
  `cd spectravo && SPECTRAVO_PORT=3001 sh install.sh` (from a clone you are already in: `SPECTRAVO_PORT=3001 sh install.sh`).
  The port is saved in `.env`, so later `docker compose up` calls keep it.
- **Already installed somewhere else?** The installer stops instead of touching that copy. Every folder is its own
  Docker project (its own containers, database and image), named by `COMPOSE_PROJECT_NAME` in that folder's `.env`.
  Run the installer in the folder you installed it in, or make a second copy in another folder with its own name and port:
  `COMPOSE_PROJECT_NAME=spectravo2 SPECTRAVO_PORT=3001 sh install.sh`. The name and port are saved in that copy's `.env`.
  Do not copy one folder's `.env` into another: it carries the project name, and two folders with the same name are one app.
- **Upgrading an install you made before this setting existed?** After `git pull`, `docker compose` stops with
  "Set COMPOSE_PROJECT_NAME" until you do ONE of these (your data is not touched either way, it is your existing
  `spectravo_pgdata` volume):
  - run `sh install.sh` again in the same folder (it adds the line for you), or
  - add the line `COMPOSE_PROJECT_NAME=spectravo` to `.env` by hand, then `docker compose up -d --build`.

  If you made a second copy with another name (such as `spectravo2`), use that name instead; `docker compose ls` shows it.
  Never leave the name out and let Docker guess: it would be the folder name, which means a new, empty database.
- **Upgrading an install you made before the database password change?** Older versions used the public default
  password `change-me` for the bundled database when `.env` had none. That default is gone: after `git pull`,
  `docker compose` stops with "run sh install.sh - an existing install must NOT type a new password" until `.env` has a
  `POSTGRES_PASSWORD`. **Run `sh install.sh` again in the same folder.** It sees your existing database volume
  (`<name>_pgdata`), writes the password that database already has into your own `.env` (never into the repository) and
  prints one line saying so. **Do not type a new password yourself:** Postgres only reads `POSTGRES_PASSWORD` when it creates
  the database, so a new value would lock web and worker out of the data you already have. To move to a random password
  later: `docker compose exec postgres psql -U spectravo -c "ALTER USER spectravo PASSWORD 'NEW'"` (`NEW` = letters and
  digits only), then put the same `NEW` on the `POSTGRES_PASSWORD=` line of `.env` and run `docker compose up -d`.
  A brand-new install gets a random 32-character password (letters and digits) from the installer, never shown on screen.

Prefer to read the script before you run it? It is [`install.sh`](install.sh), plain shell, no Node. Read it top to bottom
in a few minutes.

### The manual way

```bash
git clone https://github.com/dakshsawhneyy/spectravo.git
cd spectravo
cp .env.example .env
# set COMPOSE_PROJECT_NAME=spectravo on that line of .env (a second copy in another folder: another name, e.g. spectravo2)
# put a key on the ENCRYPTION_KEY= line of .env:  openssl rand -base64 32   (or: npm run gen-key)
# put a password of letters and digits ONLY on the POSTGRES_PASSWORD= line of .env (there is no default: docker compose stops without one)
docker compose up --build
```

Then open <http://127.0.0.1:3000>, or check `curl http://127.0.0.1:3000/api/health`. Also put `APP_BASE_URL=http://127.0.0.1:3000` on the `APP_BASE_URL=` line of `.env`: the Connect pages need it, and they will not guess it.
You should see `{"ok":true,"db":"up"}`.

The app listens on `127.0.0.1` only, because the login is basic: failed sign-ins are rate limited (see [docs/security.md](docs/security.md)), but there is no password reset and the page is plain http, not https. Postgres is not exposed outside Docker.

Check that web, worker and database really talk to each other (needs `curl`; run it from a Linux/macOS/WSL shell):

```bash
bash scripts/smoke.sh
```

Stop everything and delete the database volume: `docker compose down -v`.

## Schedule a post, and get told when it goes out (or doesn't)

Pick a date and time **in your time zone** on the home page. Spectravo stores it as UTC (and shows you both), and the
worker publishes it. Things worth knowing:

- **A clock change can't double-post or lose a post.** If you pick a time that does not exist (02:30 on the day the clocks
  jump forward), it is moved forward by the length of the gap (to 03:30). If a time happens twice (01:30 when the clocks go
  back), the first one is used. The form tells you before you press the button.
- **It only goes out late by a little.** If the worker was off at the scheduled time, it still posts up to 15 minutes late
  (`MISSED_GRACE_MINUTES`). After that it does **not** post a stale post: it is marked *Missed*, you are told, and you
  choose "Post it now" or a new time.
- **Only failures that are proven "not posted" are retried**, after 1, 5 and 15 minutes (4 tries in all). Exactly three
  cases: Bluesky says "slow down" (429); Spectravo could not renew the Bluesky login right now (`refresh_*`); or an
  answer Spectravo couldn't be sure about (a timeout, a server error, a broken connection) and Bluesky still has **no
  record** of the post after 2 minutes. That last one is the only "unsure" case that is re-sent. **Every try for one
  post uses the same post ID** (the first try's, even if a "slow down" answer came in between), so if an earlier request
  turns up late, Bluesky refuses the duplicate and Spectravo finds the one post. (Side effect: the post ID is a
  timestamp, so after a long run of retries it can be up to about 21 minutes older than the post itself. Harmless.) If
  Bluesky does have the post, it is just marked live and never re-sent. Bad content and rejected logins are never
  retried.
- **Alerts.** Set one (or both) in `.env`, then restart the worker. They are secrets: they stay in `.env`, never in the
  database, and are never printed.

  ```bash
  # Discord: channel settings > Integrations > Webhooks > Copy URL
  DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
  # ntfy (phone push, free): pick a hard-to-guess topic, install the ntfy app, subscribe to it
  NTFY_TOPIC=my-hard-to-guess-spectravo-topic
  # NTFY_URL=https://ntfy.sh   NTFY_TOKEN=...   (only if you self-host ntfy / use a protected topic)
  # Where the links inside alerts point, and the address the Connect pages use (the Connect pages have no default: the installer writes it)
  APP_BASE_URL=http://127.0.0.1:3000
  ```

  You get one message when a post is live, and one when something went wrong (what happened, and what to do), with a link.
  If the alert service is down, the post still goes out exactly once; the alert is retried later.
- If the **worker itself** is not running, nothing can alert you (the thing that sends alerts is the worker). The home page
  and the post page still show the truth when you open them.

## See your week, and take your data with you

- **Week** (top menu): one list per question, for one week (Monday to Sunday, in your time zone): *Coming up*, *Live* (with a
  link to the real post), *Failed* (with the reason) and *Missed* (it was not sent late). One line per platform of each post.
  Failures and misses from the 60 days before the current week stay on the current week until you deal with them.
- **Settings** (top menu): your time zone, which alert channel is on (read from `.env`, never shown), and which accounts are
  connected. Nothing else is configurable.
- **Export**: the footer of every page says "Your data: Download everything (JSON) / Spreadsheet (CSV)", and the bottom of
  the Week page has the same two buttons plus three smaller spreadsheets (schedule, every try to send, connected accounts).
  Settings has no download. The files hold your posts, each platform's text, status, times and links, and your account names. They never hold a login, token, key or password hash.
  In the CSV, a cell that starts with `=`, `+`, `-` or `@` gets a leading apostrophe so a spreadsheet cannot run it as a
  formula; the JSON keeps your text exactly.

## Develop it

You need Node 22+. Most tests need no database; the integration tests (scheduling, the sweeper, break-it) need a Postgres.

```bash
cp .env.example .env
npm install
npm run lint && npm run typecheck && npm test           # integration tests are skipped without TEST_DATABASE_URL
# with a migrated Postgres:   TEST_DATABASE_URL=postgres://... npm test
# the "restart the database under a running worker" test restarts the server, so it has its own command:
#   TEST_DATABASE_URL=postgres://... PG_RESTART_CMD='docker stop <id> && sleep 8 && docker start <id>' npm run test:breakit
```

## What is in the box

- `web`: Next.js (UI + API)
- `worker`: the same code base, run as a separate process for background jobs (pg-boss)
- `postgres`: data and the job queue. That is the whole stack. No Redis.

## Licence

[AGPL-3.0](LICENSE). See [CONTRIBUTING.md](CONTRIBUTING.md). A CLA will be required for outside code contributions.
