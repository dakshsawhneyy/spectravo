#!/bin/sh
# Spectravo one-step installer.
#
#   curl -fsSL https://raw.githubusercontent.com/dakshsawhneyy/spectravo/main/install.sh | sh
#   (or, from a clone:)  sh install.sh
#
# What it does, in order. Every step is safe to run twice.
#   1. Checks Docker (running, Compose 2.24 or newer) and curl.
#   2. Finds the repo: the current folder, ./spectravo, or `git clone`s it into ./spectravo.
#   3. Creates .env from .env.example if missing, and fills in ENCRYPTION_KEY if it is empty.
#      The key is never printed and an existing key is never replaced.
#   4. `docker compose up -d --build`, then waits for /api/health to say {"ok":true,"db":"up"}.
#
# It needs no Node. Optional settings (environment variables):
#   SPECTRAVO_PORT          host port for the web app (default 3000; can also be set in .env)
#   SPECTRAVO_REPO          git URL to clone (default: the official repo)
#   SPECTRAVO_WAIT_SECONDS  how long to wait for the app to come up (default 180)
#
# POSIX sh on purpose: works with dash (Ubuntu/WSL), bash/zsh in sh mode (macOS) and git-bash.

set -eu

REPO_URL="${SPECTRAVO_REPO:-https://github.com/dakshsawhneyy/spectravo.git}"
WAIT_SECONDS="${SPECTRAVO_WAIT_SECONDS:-180}"
KEY_TMP=""

# Remove the temporary .env copy if we are interrupted half way through writing the key.
trap '[ -z "$KEY_TMP" ] || rm -f "$KEY_TMP"' EXIT

step() { printf '\n==> %s\n' "$*"; }
say() { printf '    %s\n' "$*"; }

# fail "what went wrong" "how to fix it" ...   (every argument after the first is one line of advice)
fail() {
  printf '\nERROR: %s\n' "$1" >&2
  shift
  for line in "$@"; do printf '  %s\n' "$line" >&2; done
  exit 1
}

# True if $1 is a Spectravo checkout (the three files we need, and the compose project is ours).
is_repo() {
  [ -f "$1/docker-compose.yml" ] && [ -f "$1/.env.example" ] && [ -f "$1/Dockerfile" ] &&
    grep -q '^name: spectravo' "$1/docker-compose.yml"
}

# ---------------------------------------------------------------------------------------------
step "1/5 Checking Docker"

command -v docker >/dev/null 2>&1 || fail "Docker is not installed (no 'docker' command found)." \
  "Install Docker, then run this again:" \
  "  macOS / Windows: Docker Desktop  https://docs.docker.com/desktop/" \
  "  Linux:           Docker Engine + the Compose plugin  https://docs.docker.com/engine/install/" \
  "  Windows users: run this inside WSL (Ubuntu) or git-bash, with Docker Desktop's WSL integration on."

command -v curl >/dev/null 2>&1 || fail "curl is not installed." \
  "Install it (Debian/Ubuntu: sudo apt install curl), then run this again."

if ! server_out=$(docker version --format '{{.Server.Version}}' 2>&1); then
  case "$server_out" in
    *"permission denied"*)
      fail "Docker is installed, but your user is not allowed to talk to it." \
        "Linux fix:  sudo usermod -aG docker \"\$USER\"   then log out and back in (or run: newgrp docker)." ;;
    *)
      fail "Docker is installed, but its daemon is not running." \
        "macOS / Windows: open Docker Desktop and wait until it says it is running." \
        "Linux:           sudo systemctl start docker" \
        "Then run this again." ;;
  esac
fi

compose_raw=$(docker compose version --short 2>/dev/null || true)
[ -n "$compose_raw" ] || fail "Docker Compose v2 is missing ('docker compose version' failed)." \
  "Install the Compose plugin: https://docs.docker.com/compose/install/" \
  "(The old 'docker-compose' command with a dash is not enough.)"

# "2.40.3+ds1-0ubuntu1", "v2.24.0" and "2.29.1-desktop.1" all become major=2 minor=40 / 24 / 29.
compose_clean=$(printf '%s' "$compose_raw" | sed 's/^v//')
compose_major=$(printf '%s' "$compose_clean" | sed 's/[^0-9].*//')
compose_minor=$(printf '%s' "$compose_clean" | sed -n 's/^[0-9]*\.\([0-9]*\).*/\1/p')
if [ -z "$compose_major" ] || [ -z "$compose_minor" ]; then
  fail "Could not read the Docker Compose version (got: $compose_raw)." \
    "Please check 'docker compose version' prints something like v2.24.0 or newer."
fi
if [ "$compose_major" -lt 2 ] || { [ "$compose_major" -eq 2 ] && [ "$compose_minor" -lt 24 ]; }; then
  fail "Docker Compose $compose_raw is too old. Spectravo needs 2.24 or newer." \
    "Update Docker Desktop, or on Linux install the latest docker-compose-plugin:" \
    "  https://docs.docker.com/compose/install/"
fi
say "Docker $server_out, Compose $compose_raw: OK"

# ---------------------------------------------------------------------------------------------
step "2/5 Finding Spectravo"

if is_repo .; then
  say "Using the current folder: $(pwd)"
elif is_repo ./spectravo; then
  cd ./spectravo
  say "Using ./spectravo: $(pwd)"
else
  command -v git >/dev/null 2>&1 || fail "git is not installed, so Spectravo cannot be downloaded." \
    "Install git (Debian/Ubuntu: sudo apt install git), then run this again."
  [ ! -e ./spectravo ] || fail "./spectravo already exists but is not a Spectravo checkout." \
    "Move it away, or run this from another folder."
  say "Downloading into ./spectravo"
  git clone --depth 1 "$REPO_URL" spectravo </dev/null || fail "git clone failed ($REPO_URL)." \
    "Check your internet connection and that the address is right."
  cd ./spectravo
fi

# ---------------------------------------------------------------------------------------------
step "3/5 Setting up .env and the encryption key"

if [ -f .env ]; then
  say ".env already exists: keeping it."
else
  ( umask 077; cp .env.example .env )
  say "Created .env from .env.example."
fi

# Is ENCRYPTION_KEY already set to something? (strip carriage returns, spaces and quotes first)
existing_key=$(sed -n 's/^ENCRYPTION_KEY=//p' .env | tr -d '\r \t"'"'" | tail -n 1)

if [ -n "$existing_key" ]; then
  say "ENCRYPTION_KEY is already set in .env: keeping it (never replaced)."
else
  new_key=""
  if command -v openssl >/dev/null 2>&1; then
    new_key=$(openssl rand -base64 32 2>/dev/null | tr -d '\r\n' || true)
  fi
  if [ -z "$new_key" ]; then
    new_key=$(head -c 32 /dev/urandom | base64 | tr -d '\r\n' || true)
  fi
  # 32 random bytes in base64 is exactly 44 characters ending in "=".
  if [ "${#new_key}" -ne 44 ]; then
    fail "Could not generate a random encryption key." \
      "Neither 'openssl rand -base64 32' nor 'head -c 32 /dev/urandom | base64' worked here." \
      "Install openssl, or put a key on the ENCRYPTION_KEY= line of .env yourself, then run this again."
  fi
  KEY_TMP=".env.tmp.$$"
  # Pass the key through the environment, not the command line, so it never shows up in `ps`.
  ( umask 077
    KEY_VALUE="$new_key" awk '
      BEGIN { k = ENVIRON["KEY_VALUE"]; done = 0 }
      /^ENCRYPTION_KEY=/ && !done { print "ENCRYPTION_KEY=" k; done = 1; next }
      { print }
      END { if (!done) print "ENCRYPTION_KEY=" k }
    ' .env > "$KEY_TMP" )
  chmod 600 "$KEY_TMP" 2>/dev/null || true
  mv "$KEY_TMP" .env
  KEY_TMP=""
  new_key=""
  say "Generated a new ENCRYPTION_KEY and saved it in .env (not shown here)."
  say "BACK UP .env now. It holds the key that locks your saved social-account tokens."
  say "Lose it and those tokens cannot be read again (you would reconnect your accounts)."
fi

# ---------------------------------------------------------------------------------------------
step "4/5 Starting Spectravo (the first build takes a few minutes)"

port="${SPECTRAVO_PORT:-}"
if [ -z "$port" ]; then
  port=$(sed -n 's/^SPECTRAVO_PORT=//p' .env | tr -d '\r \t"'"'" | tail -n 1)
fi
port="${port:-3000}"
case "$port" in
  '' | *[!0-9]*) fail "SPECTRAVO_PORT must be a number (got: $port)." ;;
esac
export SPECTRAVO_PORT="$port"

# Links inside alerts use APP_BASE_URL. If the port is not 3000, point it at the port we are really
# using, but ONLY when it is unset or still the default: a value you chose is never touched.
if [ "$port" != "3000" ]; then
  current_base=$(sed -n 's/^APP_BASE_URL=//p' .env | tr -d '\r \t"'"'" | tail -n 1)
  case "$current_base" in
    '' | http://localhost:3000 | http://localhost:3000/)
      KEY_TMP=".env.tmp.$$"
      ( umask 077
        BASE_VALUE="http://localhost:$port" awk '
          BEGIN { v = ENVIRON["BASE_VALUE"]; done = 0 }
          /^APP_BASE_URL=/ && !done { print "APP_BASE_URL=" v; done = 1; next }
          { print }
          END { if (!done) print "APP_BASE_URL=" v }
        ' .env > "$KEY_TMP" )
      chmod 600 "$KEY_TMP" 2>/dev/null || true
      mv "$KEY_TMP" .env
      KEY_TMP=""
      say "Set APP_BASE_URL=http://localhost:$port in .env so links in alerts match your port." ;;
    *) say "APP_BASE_URL is already set in .env: keeping it." ;;
  esac
fi

# Is something other than Spectravo already using the port? curl exit code 7 means "connection refused",
# i.e. nobody is listening, which is what we want. If Spectravo itself is already running (a second run
# of this script), that is fine too.
if [ -z "$(docker compose ps --status running -q web 2>/dev/null || true)" ]; then
  rc=0
  curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$port/" || rc=$?
  if [ "$rc" -ne 7 ]; then
    fail "Port $port is already in use by another program." \
      "Stop whatever is using it, or pick another port and run this again:" \
      "  SPECTRAVO_PORT=3001 sh install.sh"
  fi
fi

docker compose up -d --build </dev/null || fail "'docker compose up -d --build' failed." \
  "Read the error just above. Useful next steps:" \
  "  docker compose logs --tail 50" \
  "  docker compose ps -a"

# ---------------------------------------------------------------------------------------------
step "5/5 Waiting for Spectravo to answer (up to $WAIT_SECONDS seconds)"

url="http://127.0.0.1:$port/api/health"
waited=0
healthy=0
while [ "$waited" -lt "$WAIT_SECONDS" ]; do
  body=$(curl -fsS --max-time 5 "$url" 2>/dev/null || true)
  case "$body" in
    *'"ok":true'*'"db":"up"'* | *'"ok": true'*'"db": "up"'*) healthy=1; break ;;
  esac
  sleep 3
  waited=$((waited + 3))
  if [ $((waited % 15)) -eq 0 ]; then say "still starting... (${waited}s)"; fi
done

if [ "$healthy" -ne 1 ]; then
  docker compose ps -a >&2 || true
  fail "Spectravo did not become healthy within $WAIT_SECONDS seconds." \
    "Look at what the containers say:  docker compose logs --tail 50" \
    "Then run this script again; it is safe to repeat."
fi

printf '\nSpectravo is running.\n'
printf '\n  Open http://localhost:%s\n\n' "$port"
say "Health check: $(printf '%s' "$body")"
say "Back up .env (it holds your encryption key). Do not commit it or share it."
say "Stop:               docker compose down      (your data is kept)"
say "Stop and erase all: docker compose down -v   (deletes the database)"
