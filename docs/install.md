# Install Spectravo on Windows, macOS or Linux

One command starts everything (the app, the background worker and the database) on your own computer. This page says, for each kind of computer, what to do, what you should see, how long it takes, and **what has been tested and what has not**. If a path says *untested*, nobody has run it yet: it may work, but this page does not promise it.

Words used here: **Docker** is the program that runs Spectravo's parts in boxes (containers). **WSL** (Windows Subsystem for Linux) is a Linux that runs inside Windows; **Ubuntu** is the Linux most people pick there.

## What has been tested (and what has not)

Last run: 22 December 2026, on one PC. Windows 11 with WSL 2, Ubuntu 26.04 inside WSL, **Docker Engine 29.1.3 with Compose 2.40.3 installed inside Ubuntu from Ubuntu's own packages** (`docker.io` and `docker-compose-v2`; no Docker apt repository; not Docker Desktop).

| Computer | Status | What the proof is |
|---|---|---|
| Windows 11 + WSL2 (Ubuntu) + Docker Engine inside Ubuntu from **Ubuntu's own packages** (`docker.io` + `docker-compose-v2`), folder in the Linux home | **Tested end to end** | Fresh install, a second run, the `curl ... \| sh` form, an install with another port, and Windows' own `curl.exe` reached the app |
| The same, folder on the Windows drive (`/mnt/c/...`) | **Tested**, works, with two limits (below) | Fresh install and a second run |
| Windows 11 + WSL2 + Docker Engine from **Docker's own apt repository** (`docker-ce` + `docker-compose-plugin`, the docs.docker.com route) | **Untested** | The test PC does not have that repository. Only the package names were checked (below) |
| Windows 11 + WSL2 + **Docker Desktop** (WSL integration on) | **Untested** | Docker Desktop is not installed on the test PC |
| Windows with Git Bash only, PowerShell or cmd | **Not supported** | There is no Docker in Git Bash on the test PC, so the installer stops at step 1 (the helper functions inside the script do run in Git Bash). If a Git Bash does have a `docker` (Docker Desktop adds one), the installer prints a NOTE ("not supported here, use Ubuntu (WSL)") and goes on; nobody has run it that way. PowerShell: not run |
| Ubuntu (or another Linux) on a normal PC or server | **Untested** as a plain machine | Only Ubuntu inside WSL was run. Same Docker, same files, but nobody ran it on a plain Linux machine |
| macOS (Apple Silicon or Intel), Docker Desktop | **Untested** | No Mac was available. The two base images Spectravo builds on (`node:22-alpine`, `postgres:17-alpine`) do exist for Apple's chip (checked in Docker's registry), but the build itself has not been run on a Mac |
| Linux on 64-bit ARM (arm64: a Raspberry Pi with a 64-bit system, cloud ARM) | **Untested** | Same as macOS. A 32-bit ARM system is not covered at all: the app's build tools have no 32-bit ARM version |
| WSL 1, Windows containers | **Not supported / untested** | |

## Windows 11 (use WSL2)

Spectravo's installer is a Linux shell script and Spectravo runs in Linux containers, so on Windows you run it **inside Ubuntu (WSL)**. A PowerShell version was considered and not built: it would have been a second copy of ~500 lines that could not be tested on the test PC, and no comparable open-source tool offers one.

1. **Get Ubuntu in WSL.** Open PowerShell once and type `wsl --install`, then restart Windows. After that, open the **Ubuntu** app from the Start menu and choose a user name and password. *(This step comes from Microsoft's documentation; the test PC already had it, so I did not run it.)*
2. **Get Docker inside it.** Pick ONE. The two Docker-Engine routes use different packages and do not mix:
   - **Docker Engine from Ubuntu's own packages: this is the setup that was tested.** In the Ubuntu window: `sudo apt-get update && sudo apt-get install docker.io docker-compose-v2`, then `sudo usermod -aG docker "$USER"` (close and reopen the Ubuntu window afterwards) and `sudo service docker start`. The test PC runs exactly these two packages (Docker 29.1.3, Compose 2.40.3, from Ubuntu's archive). They were already installed there, so the install command itself was not re-run; `apt-get install -s docker.io docker-compose-v2` there says both are already the newest version.
   - **Docker Engine from Docker's own apt repository** (`docker-ce` + `docker-compose-plugin`): follow <https://docs.docker.com/engine/install/ubuntu/>. **Untested.** That page asks you to remove Ubuntu's `docker.io` and `docker-compose-v2` first. On the tested PC `apt-get install -s docker-compose-plugin` says `Unable to locate package`: that package exists only after Docker's repository is added (it is in Docker's repository listing for Ubuntu, checked 22 December 2026).
   - **Docker Desktop for Windows** with *Settings > Resources > WSL integration* switched on for Ubuntu (**untested**).
3. **Open a new Ubuntu window and stay in your Linux home folder:**
   ```bash
   cd ~
   curl -fsSL https://raw.githubusercontent.com/dakshsawhneyy/spectravo/main/install.sh | sh
   ```
4. **Open <http://127.0.0.1:3000>** in your normal Windows browser. (Windows' own `curl.exe` reached the app on the test PC; a real browser was not used.)

**Keep the folder in your Linux home (`~`), not under `C:` (`/mnt/c/...`).** The installer works on the Windows drive too, but it is slower (sending the files to Docker took 2.3 seconds instead of 0.1 on the test PC) and the secret file `.env` is not protected there (it showed permissions `777` although the installer asked for `600`). The installer prints a note when it sees this. It does not stop. If you read the note before the install has finished, you can press Ctrl-C and start again from `~`. **Once an install has finished on the Windows drive, do not just run the installer again from `~`:** it stops with "Spectravo is already installed in /mnt/c/...", because that install is a Docker project that remembers its folder. Move it as described in "Moving an install off the Windows drive" below.

If Windows is the one holding the port (a program already listens on 3000), the installer notices: Linux cannot see Windows programs, so it asks Windows too, and stops **before starting anything** with: *"Port 3000 is already in use by a program on Windows."* Pick another port (see below).

### Moving an install off the Windows drive

Your data lives in a Docker volume, not in the folder, so moving is: stop it, copy the one secret file, start it from the new folder. The new folder must use the **same `.env`** (it carries the Docker project name, so the new copy finds the same database). Example for a folder `/mnt/c/Users/you/spectravo`:

```bash
cd /mnt/c/Users/you/spectravo && docker compose down        # stops it; "down" without -v keeps your data
cd ~ && git clone https://github.com/dakshsawhneyy/spectravo.git && cd spectravo
cp /mnt/c/Users/you/spectravo/.env .env && chmod 600 .env  # the same key, password and project name
sh install.sh                                                # starts it from here; finds the old database
```

Afterwards you can delete the old folder on the Windows drive. **Never run `docker compose down -v`** in these steps: `-v` deletes the database. Executed on the test PC with a throw-away copy (22 December 2026): the data written before the move was still there after it.

## macOS (untested)

1. Install Docker Desktop for Mac: <https://docs.docker.com/desktop/setup/install/mac-install/>. Open it once and wait until it says Docker is running.
2. Open Terminal and run:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/dakshsawhneyy/spectravo/main/install.sh | sh
   ```
3. Open <http://127.0.0.1:3000>.

**Untested**: nobody has run this on a Mac. If it fails, the message names the next step for macOS; please tell us what you saw.

## Linux (untested as a plain machine)

1. Install Docker Engine and the Compose plugin: <https://docs.docker.com/engine/install/>. Your user must be allowed to use Docker (`sudo usermod -aG docker "$USER"`, then log out and in).
2. Run:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/dakshsawhneyy/spectravo/main/install.sh | sh
   ```
3. Open <http://127.0.0.1:3000>.

## What you should see

Five steps, then the address. On the test PC (a fresh clone; the output of the Docker build is left out here):

```text
==> 1/5 Checking Docker
    Docker 29.1.3, Compose 2.40.3+ds1-0ubuntu1: OK
==> 2/5 Finding Spectravo
==> 3/5 Setting up .env and the encryption key
    Created .env from .env.example.
    Generated a new ENCRYPTION_KEY and saved it in .env (not shown here).
    BACK UP .env now. It holds the key that locks your saved social-account tokens.
==> 4/5 Starting Spectravo (the first build takes a few minutes)
==> 5/5 Waiting for Spectravo to answer (up to 180 seconds)

Spectravo is running.

  Open Spectravo at http://127.0.0.1:3000
    Health check: {"ok":true,"db":"up"}
```

No red "pull access denied" lines are printed on a first install any more (they were, twice, before this change; they were harmless).

**How long?** Measured on the test PC (20 CPU cores, 7.8 GB of memory given to WSL), with Docker's base images already downloaded: a fresh install took **19 to 65 seconds** when most of the image was cached, and a build from nothing took **118 seconds**. Downloading the two base images for the first time is not in these numbers (not measured), and a slower laptop will take longer (not measured). Plan for **a few minutes** the first time; the installer waits up to 3 minutes for the app to answer, then tells you how to look at the logs.

## Another port, or a second copy

Port 3000 busy? The installer tells you which command shows the program that uses it, and gives the exact line to run again with the next port, for example `cd spectravo && SPECTRAVO_PORT=3001 sh install.sh`. The port is saved in `.env`.

More about second copies and upgrades is in the README.

## When something goes wrong

The installer stops with a sentence that starts with `ERROR:` and one or more lines saying what to do. The most common ones, as they are written in the installer:

| You see | It means | Do this |
|---|---|---|
| `Docker is not installed (no 'docker' command found).` / `Docker is not available inside WSL` | No Docker where the installer runs | Follow step 2 of your computer above |
| `Docker Desktop is on this PC, but its WSL integration is off for this Linux.` | Docker Desktop is installed but not connected to this Ubuntu | Docker Desktop > Settings > Resources > WSL integration: switch on Ubuntu, Apply & restart, open a NEW Ubuntu window |
| `Docker is installed but not running.` | Docker is installed but stopped | Open Docker Desktop and wait for "running" (macOS, Windows); `sudo systemctl start docker` (Linux); `sudo service docker start` (Docker Engine inside WSL) |
| `Docker is installed, but your user is not allowed to talk to it.` | Linux permission | `sudo usermod -aG docker "$USER"`, log out and in |
| `Docker Compose v2 is missing` | You have no `docker compose` (with a space). An old separate `docker-compose` is named in the message if you have it | Update Docker Desktop. On Ubuntu with its own packages (`docker.io`): `sudo apt-get install docker-compose-v2`. On Ubuntu with Docker's own apt repository (`docker-ce`): `sudo apt-get install docker-compose-plugin`. The installer's message lists both |
| `Port 3000 is already in use by another program.` | Something on this computer uses the port | Run the command shown, or use the next port as the message says |
| `Port 3000 is already in use by a program on Windows.` | WSL only: a Windows program holds the port | Close it, or use the next port |
| `This is Git Bash on Windows, and there is no Docker here.` | You are in Git Bash | Open Ubuntu (WSL) instead: the section "Windows 11 (use WSL2)" above |
| `NOTE: this is Git Bash on Windows.` | You are in Git Bash and it has a `docker`. The installer goes on, but this was never run | Use Ubuntu (WSL) instead: the section "Windows 11 (use WSL2)" above |

## Known limits (honest list)

* **Windows only through WSL2.** No PowerShell or double-click installer exists today.
* **The Docker-Desktop-with-WSL way, macOS, plain Linux, 64-bit ARM (arm64) and Docker Desktop in general are untested** (table above). The error messages for those computers are tested with a fake `docker`, which proves the sentences, not the installs.
* **Docker Engine inside WSL only runs while WSL runs.** WSL can stop itself when no Ubuntu window is open (it happened to our test runs here; how it behaves on your PC depends on your WSL settings). Open an Ubuntu window to start it again. The compose file asks Docker to restart Spectravo's containers by itself (`restart: unless-stopped`); that restart was not tested on its own. Docker Desktop behaves differently (untested).
* **Slow on the Windows drive**, and `.env` is not protected there (above).
* **Spectravo listens on `127.0.0.1` only**: you open it on the same computer. Phones or other computers cannot reach it (on purpose: the login is basic).
* **A company or VPN proxy** is ignored for addresses on your own computer (the installer asks for `--noproxy '*'`), so it cannot make a free port look busy. Docker itself still needs to download images through your network.
* **Times and sizes are from one fast PC.** A computer with 4 GB of memory: untested. Docker Desktop's own licence rules for companies are Docker's, not Spectravo's.
* **For people who change the code:** `docker compose up --build` runs `next build`, and that also type-checks the test files under `src/` (the `.dockerignore` does not leave them out). A type mistake in a test file therefore breaks a fresh install, not only the tests. `npx tsc --noEmit` (CI runs it) catches it first. Leaving test files out of the image build is proposed, not done.
* Compose versions other than 2.40.3 were not run; the installer accepts 2.24 or newer.

## Removing it

`docker compose down` stops it and keeps your data. `docker compose down -v` stops it and **deletes the database**.
