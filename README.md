# Spectravo

**Free. Light. Honest.** Write once, post to X, LinkedIn and Bluesky. Run it yourself with one command.

> **Status: not usable yet.** Built in public, Day 1 (1 Dec 2026).
> Right now this repo is a skeleton: a web app, a background worker and a database that start together and
> talk to each other. You cannot connect an account or publish a post yet.
> Next up: publishing one post to Bluesky, end to end.

## Run it

You need Docker with Compose v2.

```bash
git clone https://github.com/dakshsawhneyy/spectravo.git
cd spectravo
docker compose up --build
```

Then open <http://localhost:3000>, or check `curl http://localhost:3000/api/health`.
You should see `{"ok":true,"db":"up"}`.

The app listens on `127.0.0.1` only, because there is no login yet. Postgres is not exposed outside Docker.

Optional: copy `.env.example` to `.env` to change settings. Before you connect real accounts (a later milestone), run `npm run gen-key` and put the key in `.env`.

Check that web, worker and database really talk to each other (needs `curl`; run it from a Linux/macOS/WSL shell):

```bash
bash scripts/smoke.sh
```

Stop everything and delete the database volume: `docker compose down -v`.

## Develop it

You need Node 22+. Tests need no database; running the app on your host needs a Postgres (see `.env.example`).

```bash
cp .env.example .env
npm install
npm run lint && npm run typecheck && npm test
```

## What is in the box

- `web`: Next.js (UI + API)
- `worker`: the same code base, run as a separate process for background jobs (pg-boss)
- `postgres`: data and the job queue. That is the whole stack. No Redis.

## Licence

[AGPL-3.0](LICENSE). See [CONTRIBUTING.md](CONTRIBUTING.md). A CLA will be required for outside code contributions.
