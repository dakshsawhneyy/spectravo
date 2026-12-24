import { fact } from "../app-facts";
import type { DocPage } from "../types";
import { docPageInfo } from "../pages";

const cmd = fact("readme.oneLine");
// The one-line install with a name and a port in front of `sh`: the only form that works from a new, empty folder (S-277 F1).
const secondCmd = cmd.replace(/\| sh$/, "| COMPOSE_PROJECT_NAME=spectravo2 SPECTRAVO_PORT=3001 sh");

export const INSTALL: DocPage = {
  ...docPageInfo("install"),
  lead: "One command starts Spectravo, its background worker and its database on your own computer. Pick your computer below. Plan for a few minutes.",
  blocks: [
    { t: "h2", id: "need", text: "What you need" },
    {
      t: "list",
      items: [
        "Docker, with Compose 2.24 or newer. Docker is the program that runs Spectravo's parts in boxes (containers).",
        "`curl`, to fetch the installer, and `git`, which the one-line install uses to download Spectravo.",
        "Nothing else: no Node, and no key to make by hand. The installer makes the key.",
      ],
    },
    {
      t: "note",
      tone: "today",
      title: "What has really been run",
      text: "One setup was run from start to finish, on one PC on 22 December 2026: Windows 11 with WSL2 and Ubuntu, with Docker Engine 29.1.3 and Compose 2.40.3 from Ubuntu's own packages. Every other row below says **Untested**: nobody has run it, it may work, and this page does not promise it.",
    },
    {
      t: "table",
      head: ["Your computer", "Status"],
      rows: [
        ["Windows 11 + WSL2 (Ubuntu) + Docker Engine from Ubuntu's own packages, folder in your Linux home", "Tested start to finish"],
        ["Windows 11 + WSL2 + Docker Engine from Docker's own apt repository", "Untested"],
        ["Windows 11 + WSL2 + Docker Desktop", "Untested"],
        ["Windows with only PowerShell, cmd or Git Bash", "Not supported"],
        ["Ubuntu or another Linux on a normal PC or server", "Untested"],
        ["macOS (Apple silicon or Intel) with Docker Desktop", "Untested"],
        ["Linux on 64-bit ARM, for example a Raspberry Pi with a 64-bit system", "Untested"],
      ],
    },

    { t: "h2", id: "windows", text: "Windows 11: use WSL2" },
    { t: "p", text: "Spectravo's installer is a Linux shell script, and Spectravo runs in Linux containers. On Windows you run it inside Ubuntu (WSL), not in PowerShell or Git Bash. WSL is a Linux that runs inside Windows; Ubuntu is the Linux most people pick there." },
    {
      t: "steps",
      items: [
        "**Get Ubuntu in WSL.** Open PowerShell once, as administrator, and type `wsl --install`, then restart Windows. Then open the Ubuntu app from the Start menu and choose a user name and password. This step comes from [Microsoft's instructions](https://learn.microsoft.com/en-us/windows/wsl/install); the test PC already had it, so it was not run again.",
        "**Get Docker inside Ubuntu.** The way that was tested, in the Ubuntu window: `sudo apt-get update && sudo apt-get install docker.io docker-compose-v2`, then `sudo usermod -aG docker \"$USER\"`. Close the Ubuntu window and open it again, then run `sudo service docker start`.",
        "**Open a new Ubuntu window and stay in your Linux home folder**, then run the installer (below).",
        "**Open http://127.0.0.1:3000** in your normal Windows browser.",
      ],
    },
    { t: "code", caption: "In the Ubuntu window", lines: ["cd ~", cmd] },
    {
      t: "note",
      tone: "untested",
      title: "Two other ways to get Docker are untested",
      text: "Docker Engine from [Docker's own apt repository](https://docs.docker.com/engine/install/ubuntu/) uses different package names (`docker-ce`, `docker-compose-plugin`) and does not mix with Ubuntu's `docker.io`. Docker Desktop with its WSL integration switched on has not been run either.",
    },
    {
      t: "note",
      tone: "careful",
      title: "Keep the folder in your Linux home (~), not on C:",
      text: "Under `/mnt/c/...` the installer still works, but it is slower and the secret file `.env` is not protected there (it showed permissions 777 on the test PC). If an install has already finished on the Windows drive, do not just run the installer again from `~`: it stops, because that install remembers its folder. [Moving an install off the Windows drive](repo:docs/install.md) is written out step by step in the repository.",
    },
    { t: "p", text: "Docker Engine inside WSL only runs while WSL runs. WSL can stop itself when no Ubuntu window is open; open an Ubuntu window to start it again." },

    { t: "h2", id: "macos", text: "macOS" },
    { t: "note", tone: "untested", title: "Untested", text: "Nobody has run this on a Mac. If it fails, the installer's message names the next step for macOS." },
    {
      t: "steps",
      items: [
        "Install [Docker Desktop for Mac](https://docs.docker.com/desktop/setup/install/mac-install/). Open it once and wait until it says Docker is running.",
        "Open Terminal and run the installer (below).",
        "Open http://127.0.0.1:3000.",
      ],
    },
    { t: "code", caption: "In Terminal", lines: [cmd] },

    { t: "h2", id: "linux", text: "Linux" },
    { t: "note", tone: "untested", title: "Untested as a plain machine", text: "Only Ubuntu inside WSL was run. It is the same Docker and the same files, but nobody has run it on a plain Linux computer or server." },
    {
      t: "steps",
      items: [
        "Install [Docker Engine and the Compose plugin](https://docs.docker.com/engine/install/). Your user must be allowed to use Docker: `sudo usermod -aG docker \"$USER\"`, then log out and in.",
        "Run the installer (below).",
        "Open http://127.0.0.1:3000.",
      ],
    },
    { t: "code", caption: "In a terminal", lines: [cmd] },

    { t: "h2", id: "see", text: "What you should see" },
    { t: "p", text: "Five steps, then the address. The first build takes a few minutes. On the test PC it looked like this (the output of the Docker build is left out):" },
    {
      t: "code",
      lines: [
        "==> 1/5 Checking Docker",
        "==> 2/5 Finding Spectravo",
        "==> 3/5 Setting up .env and the encryption key",
        "==> 4/5 Starting Spectravo (the first build takes a few minutes)",
        "==> 5/5 Waiting for Spectravo to answer (up to 180 seconds)",
        "Spectravo is running.",
        "  Open Spectravo at http://127.0.0.1:3000",
        "    Health check: " + fact("install.healthy"),
      ],
    },
    { t: "p", text: "The first time you open the address, Spectravo asks you to create the one account it will have. After that, [connect Bluesky](/docs/connect-bluesky/)." },
    { t: "p", text: "**How long?** Plan for a few minutes. On the test PC (20 CPU cores), timed installs took between 19 and 144 seconds. The longest, 144 seconds, was with Docker's base images already downloaded, so how long yours takes depends on your computer, on what Docker has already stored, and on how busy the computer is. The first download of the base images is not in those numbers, and no slower computer was timed. If you would rather read the script first, it is [install.sh](repo:install.sh): plain shell, a few minutes to read." },

    { t: "h2", id: "back-up", text: "Back up .env" },
    {
      t: "note",
      tone: "careful",
      title: "The installer makes a key and saves it in .env",
      text: "It is never printed and never replaced. If you lose it, your saved account logins cannot be read again and you would reconnect your accounts. Copy `.env` somewhere safe, and never put it in a public place.",
    },

    { t: "h2", id: "port", text: "Port 3000 busy? A second copy?" },
    { t: "p", text: "If port 3000 is taken, the installer stops before it starts anything and prints the exact line to run again with the next port:" },
    { t: "code", lines: [fact("readme.port")] },
    { t: "p", text: "The port is saved in `.env`, and the installer writes `APP_BASE_URL` with the same port. Running the installer twice in the same folder is safe: it keeps your data and your key. On an older install it also moves `APP_BASE_URL` to 127.0.0.1 (see [Where to run it](/docs/where-to-run/))." },
    { t: "p", text: "**A second copy** needs its own folder, its own name and its own port. Make a new, empty folder in your home folder and run the one-line install there, with the name and the port in front of `sh`:" },
    { t: "code", caption: "Example names; use your own", lines: ["cd ~ && mkdir spectravo2 && cd spectravo2", secondCmd] },
    { t: "p", text: `Do not run it in the first copy's folder: there the installer stops and says "${fact("sh.secondFolder")}" and changes nothing. The second copy is downloaded into \`spectravo2/spectravo\`; run its \`docker compose\` commands in that folder.` },

    { t: "h2", id: "remove", text: "Stopping and removing it" },
    {
      t: "list",
      items: ["`docker compose down` stops Spectravo and keeps your data.", "`docker compose down -v` stops it and **deletes the database**."],
    },
    { t: "p", text: "Something went wrong? See [troubleshooting](/docs/troubleshooting/). Every known limit is in [docs/install.md](repo:docs/install.md) in the repository." },
  ],
};
