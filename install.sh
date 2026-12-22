#!/bin/sh
# Spectravo one-step installer.
#
#   curl -fsSL https://raw.githubusercontent.com/dakshsawhneyy/spectravo/main/install.sh | sh
#   (or, from a clone:)  sh install.sh
#
# What it does, in order. Every step is safe to run twice.
#   1. Checks Docker (running, Compose 2.24 or newer) and curl.
#   2. Finds the repo: the current folder, ./spectravo, or `git clone`s it into ./spectravo.
#   3. Refuses to run if Spectravo is already installed in ANOTHER folder (it would take that copy over).
#      Picks this folder's Docker project name (default spectravo; see below) and saves it in .env as
#      COMPOSE_PROJECT_NAME, so every copy of the repo is its own Docker project: its own containers,
#      database volume and image. Creates .env from .env.example if missing, and fills in ENCRYPTION_KEY
#      if it is empty. The key is never printed and an existing key is never replaced.
#      Also fills in POSTGRES_PASSWORD: a new install gets a random one (32 letters and digits, never printed); an
#      existing install keeps the password its database already has (it never invents a new one for an old database).
#      Also sets APP_BASE_URL=http://127.0.0.1:<port> (the one address the Connect pages and alert links use) on a new install; an
#      older default (http://localhost:<port>) is changed only when you run this script again, and a value you chose is kept.
#   4. `docker compose up -d --build`, then waits for /api/health to say {"ok":true,"db":"up"}.
#
# It needs no Node. Optional settings (environment variables):
#   SPECTRAVO_PORT          host port for the web app (default 3000). Saved in .env, so it sticks.
#   COMPOSE_PROJECT_NAME    Docker project name for a SECOND copy (e.g. spectravo2). Saved in .env.
#                           Leave it unset for your first copy (spectravo) or an install you already have.
#   SPECTRAVO_REPO          git URL to clone (default: the official repo)
#   SPECTRAVO_WAIT_SECONDS  how long to wait for the app to come up (default 180)
#   SPECTRAVO_WINDOWS_CURL  WSL only: the Windows curl used to ask Windows about the port (default curl.exe)
#
# POSIX sh on purpose: tested with dash (Ubuntu in WSL). macOS (sh = bash in POSIX mode) has not been run; Git Bash has no Docker
# here, so only its helper functions were run (see docs/install.md for what is tested and what is not).
#
# Everything that runs is inside main(), and main is called on the LAST line. If a download is cut
# short, the shell hits a syntax error before main is called, so half a script never runs.

set -eu

REPO_URL="${SPECTRAVO_REPO:-https://github.com/dakshsawhneyy/spectravo.git}"
WAIT_SECONDS="${SPECTRAVO_WAIT_SECONDS:-180}"
# WSL only: the Windows-side curl used to ask Windows about a port (see windows_side_answers). Set it if curl.exe is not on your PATH.
WIN_CURL="${SPECTRAVO_WINDOWS_CURL:-curl.exe}"
# Where the Windows steps are written down (the installer may be running from a pipe, with no docs next to it).
DOCS_URL="https://github.com/dakshsawhneyy/spectravo/blob/main/docs/install.md"
KEY_TMP=""

# Remove the temporary .env copy if we stop half way through writing it.
cleanup() { [ -z "$KEY_TMP" ] || rm -f "$KEY_TMP"; }
# EXIT is not enough: in dash a signal does not run the EXIT trap, so catch Ctrl-C, kill and hangup too.
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM
trap 'cleanup; exit 129' HUP

step() { printf '\n==> %s\n' "$*"; }
say() { printf '    %s\n' "$*"; }

# Which kind of computer is this? Only used to give the right advice when something is missing.
# Sets $os_kind: macos, wsl (Linux inside Windows), gitbash (Git Bash / MSYS on Windows), linux, or other.
# `uname -r` says "...microsoft-standard-WSL2" inside WSL 2 (and "...-Microsoft" in WSL 1).
os_kind=""
detect_os() {
  os_name=$(uname -s 2>/dev/null || true)
  os_rel=$(uname -r 2>/dev/null || true)
  case "$os_name" in
    Darwin) os_kind=macos ;;
    MINGW* | MSYS* | CYGWIN*) os_kind=gitbash ;;
    Linux)
      case "$os_rel" in
        *[Mm]icrosoft* | *WSL*) os_kind=wsl ;;
        *) os_kind=linux ;;
      esac ;;
    *) os_kind=other ;;
  esac
}

# WSL only: a folder on the Windows drive (/mnt/c/...) works, but is slower, and Linux file permissions (chmod 600 on .env) do not
# apply there (executed: .env showed mode 777). Say so once; never stop. The advice must not lead into a refusal (S-194 F4: "cd ~, then run
# it again" AFTER this install had finished ends in "already installed in /mnt/c/...", because the install is a Docker project that remembers its folder).
note_if_windows_drive() {
  [ "$os_kind" = wsl ] || return 0
  case "$1" in
    /mnt/[a-zA-Z] | /mnt/[a-zA-Z]/*)
      say "NOTE: this folder is on the Windows drive ($1)."
      say "It works, but it is slower, and file permissions such as 'chmod 600' for .env do not apply on the Windows drive."
      say "For a faster install, stop now (Ctrl-C: nothing has been started yet), cd ~ and run the installer from your Linux home folder."
      say "If this install finishes here, do NOT start another one in ~: it would stop, because this one is already installed here."
      say "To move a finished install to your Linux home folder: docs/install.md, section \"Moving an install off the Windows drive\" ($DOCS_URL)." ;;
  esac
}

# One line telling the person how to find the program that holds a port (for the "port is already in use" message).
port_lookup_hint() {
  case "$os_kind" in
    macos) printf '%s' "To see which program uses it:  lsof -nP -iTCP:$1 -sTCP:LISTEN" ;;
    linux | wsl) printf '%s' "To see which program uses it:  ss -ltnp 'sport = :$1'   (add sudo to see other users' programs)" ;;
    gitbash) printf '%s' "To see which program uses it:  netstat -ano | findstr :$1   (the last number is the program's id: Task Manager > Details)" ;;
    *) printf '%s' "To see which program uses it, use netstat or lsof on your system." ;;
  esac
}

# WSL only. True if a program on WINDOWS answers on 127.0.0.1:$1. curl.exe is the Windows curl, reached through WSL's Windows
# interop; if it is not there (or interop is off) we cannot tell, and say nothing. curl exit 7 = nobody listens (free).
# 0 = answered, 28 = connected but no answer in time, 52 = empty answer, 56 = connection cut: something is listening.
windows_side_answers() {
  command -v "$WIN_CURL" >/dev/null 2>&1 || return 1
  wrc=0
  "$WIN_CURL" -s --max-time 3 --noproxy '*' "http://127.0.0.1:$1/" >/dev/null 2>&1 </dev/null || wrc=$?
  case "$wrc" in 0 | 28 | 52 | 56) return 0 ;; *) return 1 ;; esac
}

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
    grep -Eq '^name: *(spectravo|\$\{COMPOSE_PROJECT_NAME)' "$1/docker-compose.yml"
}

# Print every Docker compose project that has a Spectravo web container started from THIS folder (one
# per line, no duplicates). The label holds the folder the stack was started in, as it was typed.
projects_started_here() {
  here=$(pwd)
  here_phys=$(pwd -P)
  here_win=$(pwd -W 2>/dev/null || true) # git-bash only: the C:/... form
  for candidate in "$here" "$here_phys" "$here_win"; do
    [ -n "$candidate" ] || continue
    docker ps -a --filter "label=com.docker.compose.service=web" \
      --filter "label=com.docker.compose.project.working_dir=$candidate" \
      --format '{{.Label "com.docker.compose.project"}}' </dev/null 2>/dev/null || true
  done | sort -u | sed '/^$/d'
}

# Decide which compose project (= which containers, network, database volume and image) this folder is.
# Sets $project. Order:
#   1. COMPOSE_PROJECT_NAME in the shell (a second copy: COMPOSE_PROJECT_NAME=spectravo2 sh install.sh)
#   2. COMPOSE_PROJECT_NAME in .env (what this script saved last time)
#   3. the project this folder's containers already run in (an install made before the name was saved,
#      for example a second copy made with the command above: its database volume is <that name>_pgdata)
#   4. "spectravo" (a first install, or an existing one: its volume is spectravo_pgdata)
# If the shell and .env disagree it stops: switching names would start from an empty database.
pick_project() {
  shell_name="${COMPOSE_PROJECT_NAME:-}"
  env_name=$(get_env_var COMPOSE_PROJECT_NAME)
  if [ -n "$shell_name" ] && [ -n "$env_name" ] && [ "$shell_name" != "$env_name" ]; then
    fail "This folder is already set up as Docker project \"$env_name\" (COMPOSE_PROJECT_NAME in .env), but you asked for \"$shell_name\"." \
      "Another name means another database: you would start from an empty one (the old one stays as ${env_name}_pgdata)." \
      "To keep your data, run again without COMPOSE_PROJECT_NAME. To make a second copy, run it in a different folder."
  fi
  project="${shell_name:-$env_name}"
  if [ -z "$project" ]; then
    found=$(projects_started_here)
    case "$found" in
      '') project="spectravo" ;;
      *"
"*) fail "Spectravo containers from this folder exist in several Docker projects: $(printf '%s' "$found" | tr '\n' ' ')" \
            "Say which one you use (its database is <name>_pgdata), then run this again:" \
            "  COMPOSE_PROJECT_NAME=<name> sh install.sh" ;;
      *) project="$found"; say "Found your existing install: Docker project \"$project\" (started from this folder). Keeping it." ;;
    esac
  fi
  case "$project" in
    '' | [!a-z0-9]* | *[!a-z0-9_-]*)
      fail "COMPOSE_PROJECT_NAME \"$project\" is not allowed." \
        "Use lowercase letters, digits, - and _ only, starting with a letter or digit (for example spectravo2)." ;;
  esac
}

# set_env_var NAME VALUE: put NAME=VALUE in .env (replace the LAST NAME= line, or add one at the end).
# LAST, because get_env_var reads the last line and Docker Compose lets the last line win: reading and writing must use the same line
# (S-169 L1: with two APP_BASE_URL lines the first was rewritten, the last stayed, and every run said "Changed"). Lines that are not NAME= stay as they are.
# The value goes to awk through the environment, not the command line, so it never shows up in `ps`.
set_env_var() {
  KEY_TMP=".env.tmp.$$"
  ( umask 077
    SET_NAME="$1" SET_VALUE="$2" awk '
      BEGIN { n = ENVIRON["SET_NAME"]; v = ENVIRON["SET_VALUE"]; last = 0 }
      NR == FNR { if (index($0, n "=") == 1) last = FNR; next }
      FNR == last { print n "=" v; next }
      { print }
      END { if (!last) print n "=" v }
    ' .env .env > "$KEY_TMP" )
  chmod 600 "$KEY_TMP" 2>/dev/null || true
  mv "$KEY_TMP" .env
  KEY_TMP=""
}

# Value of NAME in .env with carriage returns, spaces and quotes removed (empty if unset).
get_env_var() {
  [ -f .env ] || return 0
  sed -n "s/^$1=//p" .env | tr -d '\r \t"'"'" | tail -n 1
}

# ensure_app_base_url PORT OLD_PORT: the address Spectravo tells the platforms to send you back to (M5a, decision D11).
# New installs get http://127.0.0.1:PORT: the connect pages need ONE address that both the page you sign in at and the
# platform's callback share, and 127.0.0.1 is the one X documents for local use. Nothing is changed by itself on an update;
# only when this script is run again, and then ONLY a value this script (or the .env.example default) wrote earlier:
#   unset                                            -> written (a silent default would register the wrong callback)
#   http://localhost:3000, http://localhost:3000/,
#   http://localhost:<PORT or OLD_PORT>,
#   http://127.0.0.1:3000/ , http://127.0.0.1:<OLD_PORT>   -> rewritten to http://127.0.0.1:PORT, with one line saying so
#   anything else (a value you chose)                -> kept, untouched
# OLD_PORT is SPECTRAVO_PORT as .env had it before this run (empty = the default, 3000: a run at the default port does not save it, so
# `SPECTRAVO_PORT=3035 sh install.sh` after a first plain run must still move http://127.0.0.1:3000 to :3035).
ensure_app_base_url() {
  eab_port="$1"
  eab_old="${2:-}"
  eab_existing="${3:-no}" # "yes" when this .env already held an ENCRYPTION_KEY before this run: an install somebody has been using
  eab_want="http://127.0.0.1:$eab_port"
  eab_cur=$(get_env_var APP_BASE_URL)
  if [ "$eab_cur" = "$eab_want" ]; then
    return 0
  fi
  eab_ours=0
  # A first run at the default port never saves SPECTRAVO_PORT (3000 is the default), so an empty OLD_PORT means the old port was 3000 (S-169 F2).
  eab_prev="${eab_old:-3000}"
  case "$eab_cur" in
    http://localhost:3000 | http://localhost:3000/ | http://127.0.0.1:3000/ | "http://localhost:$eab_port") eab_ours=1 ;;
    "http://localhost:$eab_prev" | "http://127.0.0.1:$eab_prev") eab_ours=1 ;;
  esac
  if [ -z "$eab_cur" ]; then
    set_env_var APP_BASE_URL "$eab_want"
    say "Set APP_BASE_URL=$eab_want in .env (the address the Connect pages and the alert links use)."
    # An install somebody has been using was opened at http://localhost:<port> (the old README), and the sign-in belongs to one address (S-169 L5).
    if [ "$eab_existing" = yes ]; then
      say "This copy was set up before: open Spectravo at $eab_want from now on (not at localhost) and sign in once more."
    fi
  elif [ "$eab_ours" -eq 1 ]; then
    set_env_var APP_BASE_URL "$eab_want"
    say "Changed APP_BASE_URL from $eab_cur to $eab_want in .env. Open Spectravo at the new address and sign in once more."
  else
    say "APP_BASE_URL is already set in .env: keeping it."
  fi
}

# Print 32 random characters, letters and digits ONLY (A-Za-z0-9), and nothing else. Never print it anywhere else.
# Why only letters and digits: docker-compose.yml puts the password raw inside the database URLs (user, password, host),
# so a "/", "+" or "=" (what base64 gives, as for ENCRYPTION_KEY) would break the connection of every new install.
# 32 characters out of 62 is about 190 bits. The password is not guessable and is never in the repository.
gen_db_password() {
  attempts=0
  while [ "$attempts" -lt 5 ]; do
    attempts=$((attempts + 1))
    pw=""
    if [ -r /dev/urandom ]; then
      # LC_ALL=C: tr must see bytes (macOS refuses random bytes in a UTF-8 locale). head closes the pipe once it has 32.
      pw=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom 2>/dev/null | head -c 32 || true)
    fi
    if [ "${#pw}" -ne 32 ] && command -v openssl >/dev/null 2>&1; then
      pw=$(openssl rand -base64 96 2>/dev/null | LC_ALL=C tr -dc 'A-Za-z0-9' | head -c 32 || true)
    fi
    case "$pw" in
      *[!A-Za-z0-9]*) pw="" ;;   # belt and braces: anything else is rejected
    esac
    if [ "${#pw}" -eq 32 ]; then
      printf '%s' "$pw"
      return 0
    fi
  done
  return 1
}

# Make sure .env holds a database password that matches the database. Needs $project (set by pick_project).
#   1. .env already has a real password: keep it. It is never replaced.
#   2. .env has none (empty/missing), or still the old public default "change-me":
#        a. this project's database volume ALREADY exists: that database was created with the old default
#           (compose used "change-me" when .env had no password). Write that value into .env so it keeps working,
#           and say so. NEVER invent a new password for an existing volume: Postgres only reads POSTGRES_PASSWORD
#           when it creates the database, so a new one would lock web and worker out of the data.
#        b. there is no volume yet (a fresh install): write a random password.
ensure_db_password() {
  current=$(get_env_var POSTGRES_PASSWORD)
  volume_exists=no
  # Ask Docker for the list and stop if it cannot answer: guessing "no volume" could lock an install out of its data.
  volumes=$(docker volume ls -q </dev/null 2>/dev/null) || fail "Could not ask Docker which database volumes exist." \
    "Nothing was changed. Check that Docker is running ('docker volume ls'), then run this again."
  if printf '%s\n' "$volumes" | grep -qx "${project}_pgdata"; then volume_exists=yes; fi

  case "$current" in
    '' | change-me)
      if [ "$volume_exists" = yes ]; then
        [ "$current" = change-me ] || set_env_var POSTGRES_PASSWORD change-me
        say "Your existing database (volume ${project}_pgdata) was created with the old public default password."
        say "Kept it in .env so your data keeps working. Do not just type a new one: Postgres would refuse it."
        say "To change it safely: docker compose exec postgres psql -U spectravo -c \"ALTER USER spectravo PASSWORD 'NEW'\""
        say "(NEW = letters and digits only), then put the same NEW in POSTGRES_PASSWORD in .env and run: docker compose up -d"
      else
        new_pw=$(gen_db_password) || fail "Could not generate a random database password." \
          "Neither /dev/urandom nor 'openssl rand' worked here." \
          "Put a password of letters and digits only on the POSTGRES_PASSWORD= line of .env yourself, then run this again."
        set_env_var POSTGRES_PASSWORD "$new_pw"
        new_pw=""
        say "Generated a random database password and saved it in .env (not shown here)."
      fi ;;
    *) say "POSTGRES_PASSWORD is already set in .env: keeping it (never replaced)." ;;
  esac
}

# Print the folder in a form that can be pasted after `cd` (quoted only if it needs it).
quoted_dir() {
  case "$1" in
    *[!A-Za-z0-9_./:@%+=,-]*) printf "'%s'" "$1" ;;
    *) printf '%s' "$1" ;;
  esac
}

# Stop if running `docker compose up` here would take over a Spectravo that lives somewhere else.
# All copies share the compose project name, so they would share containers and the database volume.
# $1 is "yes" if this run is about to create a NEW encryption key.
refuse_to_take_over() {
  will_make_key="$1"
  here=$(pwd)
  here_phys=$(pwd -P)

  # $project was chosen by pick_project (shell, .env, this folder's running install, or "spectravo").
  all_ids=$(docker ps -a -q --filter "label=com.docker.compose.project=$project" </dev/null 2>/dev/null || true)

  # Which of those containers belong to THIS folder? (The label holds the folder the stack was started in.)
  mine_ids=""
  if [ -n "$all_ids" ]; then
    here_win=$(pwd -W 2>/dev/null || true) # git-bash only: the C:/... form
    for candidate in "$here" "$here_phys" "$here_win"; do
      [ -n "$candidate" ] || continue
      found=$(docker ps -a -q --filter "label=com.docker.compose.project=$project" \
        --filter "label=com.docker.compose.project.working_dir=$candidate" </dev/null 2>/dev/null || true)
      mine_ids="$mine_ids
$found"
    done
  fi

  other_dir=""
  for id in $all_ids; do
    if ! printf '%s\n' "$mine_ids" | grep -qx "$id"; then
      label=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$id" </dev/null 2>/dev/null || true)
      # Compose stores the folder as it was typed, so a run through a symlink leaves the symlink path in
      # the label. If that path leads to THIS folder, the container is mine after all.
      if [ -n "$label" ] && [ "$(cd "$label" 2>/dev/null && pwd -P)" = "$here_phys" ]; then
        continue
      fi
      other_dir="${label:-another folder}"
      break
    fi
  done

  if [ -n "$other_dir" ]; then
    fail "Spectravo is already installed in $other_dir." \
      "Run it there, or make a second copy with its own name (its own database and image too)." \
      "Nothing was changed: your running Spectravo and its database were not touched." \
      "For a second copy:  cd $(quoted_dir "$here") && COMPOSE_PROJECT_NAME=spectravo2 SPECTRAVO_PORT=3001 sh install.sh"
  fi

  # No running copy elsewhere. But a fresh key next to an old database would lock that database's
  # saved tokens (they were encrypted with the old key), so do not do that either.
  if [ "$will_make_key" = "yes" ] && docker volume inspect "${project}_pgdata" >/dev/null 2>&1 </dev/null; then
    if [ -n "$all_ids" ]; then
      fail "Spectravo already has a database in this folder ($here), but .env has no ENCRYPTION_KEY." \
        "A new key would not open the saved tokens in that database." \
        "Put your old .env back (the one you backed up), then run this again." \
        "Starting over on purpose (this deletes the database):  docker compose down -v   then run this again."
    fi
    fail "Spectravo is already installed in another folder (the database volume ${project}_pgdata exists)." \
      "Run it there, or make a second copy with its own name (its own database and image too)." \
      "Nothing was changed. A new key would not open the saved tokens in the old database." \
      "For a second copy:  cd $(quoted_dir "$here") && COMPOSE_PROJECT_NAME=spectravo2 SPECTRAVO_PORT=3001 sh install.sh"
  fi
}

main() {
  # -------------------------------------------------------------------------------------------
  step "1/5 Checking Docker"

  detect_os

  if ! command -v docker >/dev/null 2>&1; then
    case "$os_kind" in
      macos)
        fail "Docker is not installed (no 'docker' command found)." \
          "Install Docker Desktop for Mac: https://docs.docker.com/desktop/setup/install/mac-install/" \
          "Open it once and wait until it says Docker is running. Then run this again." ;;
      wsl)
        fail "Docker is not available inside WSL (no 'docker' command found)." \
          "Pick one way, then run this again in a NEW Ubuntu window:" \
          "  1. Docker Desktop for Windows: https://docs.docker.com/desktop/setup/install/windows-install/" \
          "     Start it, then Settings > Resources > WSL integration: switch on this Linux, Apply & restart." \
          "  2. Docker Engine inside this Linux: https://docs.docker.com/engine/install/ubuntu/" ;;
      gitbash)
        fail "This is Git Bash on Windows, and there is no Docker here." \
          "Spectravo's installer is tested inside WSL (Ubuntu), not in Git Bash." \
          "Open the Ubuntu app (not there yet? type 'wsl --install' in PowerShell, then restart Windows)," \
          "set up Docker for WSL (docs/install.md, section \"Windows 11 (use WSL2)\": $DOCS_URL), and run the installer in that Ubuntu window." ;;
      linux)
        fail "Docker is not installed (no 'docker' command found)." \
          "Install Docker Engine and the Compose plugin: https://docs.docker.com/engine/install/" \
          "Then run this again." ;;
      *)
        fail "Docker is not installed (no 'docker' command found)." \
          "Install Docker, then run this again:" \
          "  macOS / Windows: Docker Desktop  https://docs.docker.com/desktop/" \
          "  Linux:           Docker Engine + the Compose plugin  https://docs.docker.com/engine/install/" \
          "  Windows users: run this inside WSL (Ubuntu), with Docker Desktop's WSL integration on." ;;
    esac
  fi

  command -v curl >/dev/null 2>&1 || fail "curl is not installed." \
    "Install it (Debian/Ubuntu: sudo apt install curl), then run this again."

  # Git Bash with a `docker` on the PATH (Docker Desktop puts docker.exe there) gets past every check below. It has never been run that
  # way (S-194 F3: even the "is this folder already installed?" check compares paths in a form that is UNKNOWN there). Say so, once, and go on.
  if [ "$os_kind" = gitbash ]; then
    say "NOTE: this is Git Bash on Windows. That is not supported here: the installer was tested only inside Ubuntu (WSL)."
    say "Use Ubuntu (WSL) instead: docs/install.md, section \"Windows 11 (use WSL2)\" ($DOCS_URL)."
    say "Going on anyway. If something fails, that is the likely reason."
  fi

  if ! server_out=$(docker version --format '{{.Server.Version}}' 2>&1); then
    case "$server_out" in
      *"permission denied"*)
        fail "Docker is installed, but your user is not allowed to talk to it." \
          "Linux fix:  sudo usermod -aG docker \"\$USER\"   then log out and back in (or run: newgrp docker)." ;;
      *"WSL integration"* | *"could not be found in this WSL"*)
        # Docker Desktop leaves a 'docker' stand-in in WSL that says this until the integration is switched on.
        fail "Docker Desktop is on this PC, but its WSL integration is off for this Linux." \
          "In Docker Desktop: Settings > Resources > WSL integration: switch on this Linux, then Apply & restart." \
          "Open a NEW Ubuntu window and run this again." ;;
      *)
        case "$os_kind" in
          macos)
            fail "Docker is installed but not running." \
              "Open Docker Desktop and wait until it says it is running." \
              "Then run this again." ;;
          wsl)
            fail "Docker is installed but not running." \
              "Docker Desktop: open it on Windows and wait until it says it is running." \
              "Docker Engine inside this Linux:  sudo service docker start   (or: sudo systemctl start docker)" \
              "Then run this again." ;;
          gitbash)
            fail "Docker is installed but not running." \
              "Open Docker Desktop and wait until it says it is running. Then run this again." \
              "(Spectravo's installer is tested inside WSL (Ubuntu), not in Git Bash.)" ;;
          linux)
            fail "Docker is installed but not running." \
              "Linux:  sudo systemctl start docker" \
              "Then run this again." ;;
          *)
            fail "Docker is installed but not running." \
              "macOS / Windows: open Docker Desktop and wait until it says it is running." \
              "Linux:           sudo systemctl start docker" \
              "Then run this again." ;;
        esac ;;
    esac
  fi

  compose_raw=$(docker compose version --short 2>/dev/null || true)
  if [ -z "$compose_raw" ]; then
    # An old separate 'docker-compose' (with a dash) is a common reason: say so, so nobody wonders why it "is installed".
    old_compose=""
    if command -v docker-compose >/dev/null 2>&1; then
      old_compose=$(docker-compose --version 2>/dev/null </dev/null | head -n 1 || true)
    fi
    # The package that holds `docker compose` has a DIFFERENT name depending on where Docker came from (S-204 F2, executed on Ubuntu 26.04 in WSL):
    #   Ubuntu's own packages (docker.io):             docker-compose-v2      (`apt-get install docker-compose-plugin` there says "Unable to locate package")
    #   Docker's own apt repository (docker-ce):       docker-compose-plugin  (only exists after that repository is added)
    case "$os_kind" in
      macos | gitbash) set -- "Update Docker Desktop: it comes with the Compose plugin." ;;
      wsl)
        set -- "Docker Desktop: update it (it comes with Compose)." \
          "Docker inside this Linux (Ubuntu's own packages, 'docker.io'):   sudo apt-get install docker-compose-v2" \
          "Docker inside this Linux (from Docker's own apt repository, 'docker-ce'):   sudo apt-get install docker-compose-plugin" \
          "Not sure which you have?  dpkg -l docker.io docker-ce   (the line that starts with 'ii' is yours)" ;;
      linux)
        set -- "Ubuntu/Debian with Ubuntu's own packages ('docker.io'):   sudo apt-get install docker-compose-v2" \
          "Ubuntu/Debian with Docker's own apt repository ('docker-ce'):   sudo apt-get install docker-compose-plugin" \
          "Not sure which you have?  dpkg -l docker.io docker-ce   (the line that starts with 'ii' is yours)" \
          "Other systems: https://docs.docker.com/compose/install/linux/" ;;
      *) set -- "Install the Compose plugin: https://docs.docker.com/compose/install/" ;;
    esac
    if [ -n "$old_compose" ]; then
      fail "Docker Compose v2 is missing ('docker compose version' failed)." \
        "You only have the separate 'docker-compose' command ($old_compose)." \
        "Spectravo uses 'docker compose' (with a space): the plugin of current Docker, version 2.24 or newer." \
        "$@"
    fi
    fail "Docker Compose v2 is missing ('docker compose version' failed)." \
      "$@" \
      "(The old 'docker-compose' command with a dash is not enough.)"
  fi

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
      "Update Docker Desktop, or on Linux update the Compose package (docker-compose-v2 with Ubuntu's own docker.io, docker-compose-plugin with Docker's own apt repository):" \
      "  https://docs.docker.com/compose/install/"
  fi
  say "Docker $server_out, Compose $compose_raw: OK"

  # -------------------------------------------------------------------------------------------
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
  dir=$(pwd)
  note_if_windows_drive "$(pwd -P)"

  # -------------------------------------------------------------------------------------------
  step "3/5 Setting up .env and the encryption key"

  # Which Docker project is this folder? (Also decides the database volume and the image name.)
  pick_project
  export COMPOSE_PROJECT_NAME="$project"

  # Is ENCRYPTION_KEY already set to something? (get_env_var strips carriage returns, spaces and quotes)
  existing_key=$(get_env_var ENCRYPTION_KEY)

  # Before we write anything: would starting here take over a Spectravo installed elsewhere?
  if [ -n "$existing_key" ]; then
    refuse_to_take_over no
  else
    refuse_to_take_over yes
  fi

  if [ -f .env ]; then
    say ".env already exists: keeping it."
  else
    ( umask 077; cp .env.example .env )
    say "Created .env from .env.example."
  fi

  # Save the project name, so a plain `docker compose up/down` in this folder finds the same containers and
  # database. (Compose refuses to run without it: see the top of docker-compose.yml.)
  if [ "$(get_env_var COMPOSE_PROJECT_NAME)" != "$project" ]; then
    set_env_var COMPOSE_PROJECT_NAME "$project"
    say "Saved COMPOSE_PROJECT_NAME=$project in .env (this folder's Docker project; database volume ${project}_pgdata)."
  fi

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
    set_env_var ENCRYPTION_KEY "$new_key"
    new_key=""
    say "Generated a new ENCRYPTION_KEY and saved it in .env (not shown here)."
    say "BACK UP .env now. It holds the key that locks your saved social-account tokens."
    say "Lose it and those tokens cannot be read again (you would reconnect your accounts)."
  fi

  # The database password. A new install gets a random one; an existing install keeps the one it has (see ensure_db_password).
  ensure_db_password

  # -------------------------------------------------------------------------------------------
  step "4/5 Starting Spectravo (the first build takes a few minutes)"

  env_port=$(get_env_var SPECTRAVO_PORT)
  port="${SPECTRAVO_PORT:-$env_port}"
  port="${port:-3000}"
  case "$port" in
    '' | *[!0-9]*) fail "SPECTRAVO_PORT must be a number (got: $port)." ;;
  esac
  export SPECTRAVO_PORT="$port"

  # Is something other than Spectravo already using the port? curl exit code 7 means "connection refused",
  # i.e. nobody is listening, which is what we want. If Spectravo itself is already running (a second run
  # of this script), that is fine too. (refuse_to_take_over already made sure that copy is THIS folder's.)
  # The same goes for a port CHANGE on a running install: web is up, but on the old port, so the new port
  # must be free too (otherwise `up` fails with "address already in use" and the app is left down).
  running_port=""
  if [ -n "$(docker compose ps --status running -q web 2>/dev/null || true)" ]; then
    running_port=$(docker compose port web 3000 </dev/null 2>/dev/null | sed -n 's/.*:\([0-9][0-9]*\)$/\1/p' | head -n 1 || true)
    # If we cannot tell which port it is on, assume it is the one we were asked for (skip the check).
    [ -n "$running_port" ] || running_port="$port"
  fi
  if [ "$running_port" != "$port" ]; then
    rc=0
    # --noproxy '*': an address on THIS computer must never go through a company or VPN proxy (the proxy would answer for the port).
    curl -s -o /dev/null --max-time 3 --noproxy '*' "http://127.0.0.1:$port/" || rc=$?
    if [ "$rc" -ne 7 ]; then
      next_port=$((port + 1))
      fail "Port $port is already in use by another program." \
        "$(port_lookup_hint "$port")" \
        "Stop whatever is using it, or pick another port and run this again:" \
        "  cd $(quoted_dir "$dir") && SPECTRAVO_PORT=$next_port sh install.sh"
    fi
    # WSL: the check above only sees programs inside Linux. Your browser runs on Windows, so ask Windows too.
    if [ "$os_kind" = wsl ] && windows_side_answers "$port"; then
      next_port=$((port + 1))
      fail "Port $port is already in use by a program on Windows." \
        "Linux cannot see it, but Windows answers on 127.0.0.1:$port, so your browser would open THAT program, not Spectravo." \
        "To see which one, in PowerShell or cmd:  netstat -ano | findstr :$port   (the last number is the program's id: Task Manager > Details)." \
        "Close it, or pick another port and run this again:" \
        "  cd $(quoted_dir "$dir") && SPECTRAVO_PORT=$next_port sh install.sh"
    fi
  fi

  # A port chosen on the command line is saved, so a later `docker compose up` or a second run of this
  # script keeps it (otherwise the app would quietly move back to 3000).
  if [ "$port" != "$env_port" ] && { [ -n "$env_port" ] || [ "$port" != "3000" ]; }; then
    set_env_var SPECTRAVO_PORT "$port"
    say "Saved SPECTRAVO_PORT=$port in .env so it sticks."
  fi

  # APP_BASE_URL is the one address the Connect pages and the alert links use. A NEW install gets http://127.0.0.1:<port>;
  # a value you chose is never touched (see ensure_app_base_url above).
  ensure_app_base_url "$port" "$env_port" "$([ -n "$existing_key" ] && echo yes || echo no)"

  docker compose up -d --build </dev/null || fail "'docker compose up -d --build' failed." \
    "Read the error just above. Useful next steps:" \
    "  docker compose logs --tail 50" \
    "  docker compose ps -a"

  # -------------------------------------------------------------------------------------------
  step "5/5 Waiting for Spectravo to answer (up to $WAIT_SECONDS seconds)"

  url="http://127.0.0.1:$port/api/health"
  waited=0
  healthy=0
  while [ "$waited" -lt "$WAIT_SECONDS" ]; do
    body=$(curl -fsS --max-time 5 --noproxy '*' "$url" 2>/dev/null || true)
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
  # The address you opened Spectravo at must be the address in APP_BASE_URL (your sign-in belongs to one address; the Connect pages check it).
  shown=$(get_env_var APP_BASE_URL)
  [ -n "$shown" ] || shown="http://127.0.0.1:$port"
  printf '\n  Open Spectravo at %s\n\n' "$shown"
  say "Health check: $(printf '%s' "$body")"
  say "Back up .env (it holds your encryption key). Do not commit it or share it."
  say "Stop:               docker compose down      (your data is kept)"
  say "Stop and erase all: docker compose down -v   (deletes the database)"

  # WSL: you will open this address in a Windows browser, and everything above ran inside Linux. Ask Windows (curl.exe runs on
  # the Windows side) whether it really reaches Spectravo. A different program on that port, or WSL's localhost forwarding
  # being off, would otherwise leave you looking at the wrong page after a message that said "running".
  if [ "$os_kind" = wsl ] && command -v "$WIN_CURL" >/dev/null 2>&1; then
    win_body=$("$WIN_CURL" -s --max-time 5 --noproxy '*' "$url" 2>/dev/null </dev/null | tr -d '\r' || true)
    case "$win_body" in
      *'"ok":true'*'"db":"up"'* | *'"ok": true'*'"db": "up"'*) ;;
      *)
        printf '\n'
        say "WARNING: Spectravo runs inside WSL, but Windows did not answer at $shown."
        say "Your Windows browser may show another program or nothing. The usual reasons:"
        say "  - another Windows program uses port $port: close it, or run again with SPECTRAVO_PORT=<another number>"
        say "  - WSL's localhost forwarding is off (localhostForwarding=true in .wslconfig in your Windows user folder, then: wsl --shutdown)"
        say "Meanwhile you can open $shown in a browser inside WSL." ;;
    esac
  fi
}

main "$@"
