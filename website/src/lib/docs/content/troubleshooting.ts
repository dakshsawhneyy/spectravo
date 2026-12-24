import { fact } from "../app-facts";
import type { DocPage } from "../types";
import { docPageInfo } from "../pages";

export const TROUBLESHOOTING: DocPage = {
  ...docPageInfo("troubleshooting"),
  lead: "Each problem here either happened to a real person setting Spectravo up, or is a message the app or installer really prints. Find the words you see.",
  blocks: [
    { t: "h2", id: "redirect-uri", text: "LinkedIn says redirect_uri does not match (port 3100 and port 3000)" },
    { t: "p", text: "**Why.** LinkedIn only sends you back to an address you registered, written exactly. On 23 December 2026 the first real LinkedIn connect failed because LinkedIn's redirect list held an address with port 3100, while Spectravo was running on port 3000 (reported). A different port is a different address." },
    { t: "p", text: "**Do this.** Open Spectravo's Connect LinkedIn page (`/connect/linkedin`), press Copy beside the address in the box, and put exactly that in LinkedIn: Auth tab, \"Authorized redirect URLs for your app\". Remove any older address with another port. The page spells the rule out:" },
    { t: "app", caption: "Wizard step 5", fact: "li.redirectBox" },
    { t: "app", caption: "And, if LinkedIn's own error page shows it", fact: "li.redirectMismatch" },
    { t: "p", text: "If you change the port or `APP_BASE_URL` later, the address changes and LinkedIn's list must change with it. See [Where to run it](/docs/where-to-run/)." },

    { t: "h2", id: "no-base-url", text: "APP_BASE_URL is not set" },
    { t: "app", caption: "The Connect page says", fact: "msg.noBaseUrl" },
    { t: "p", text: "**Why.** Spectravo never guesses this address: a guess would register the wrong one with the platform. A new install sets it; an older install may not have it." },
    { t: "p", text: "**Do this.** Add the line `APP_BASE_URL=http://127.0.0.1:3000` to your `.env` (use your own port if it is not 3000), then restart. `.env` is only read at start:" },
    { t: "code", caption: "In the folder where you installed Spectravo", lines: ["docker compose up -d"] },
    { t: "p", text: "If the page says instead that APP_BASE_URL is not a plain web address, it has a path, a space or a typo in it; the address must look like `http://127.0.0.1:3000` with nothing after the port." },

    { t: "h2", id: "wrong-address", text: "You were signed out, or Connect says you opened the wrong address" },
    { t: "app", caption: "The Connect page says", fact: "msg.originMismatch" },
    { t: "p", text: "**Why.** `127.0.0.1` and `localhost` are two different sites to a browser, and your sign-in exists only on the one you signed in at. The same goes for the port. If Spectravo asks you to sign in again after you switched between the two names, that is why." },
    { t: "p", text: "**Do this.** On the Connect page press the link that says \"Open this page at ...\" (it changes only the host), sign in once more, and press Connect again. If the page says \"Sign in to Spectravo in this same browser, then press Connect again\", do exactly that. From now on open Spectravo only at the address the installer printed. More in [Where to run it](/docs/where-to-run/)." },

    { t: "h2", id: "wsl", text: "The commands do not work: wsl, Ubuntu and Windows shells" },
    { t: "p", text: "**Why.** The installer and the `docker compose` commands in these docs are for a Linux shell. On Windows that is the Ubuntu window (WSL2), not PowerShell, cmd or Git Bash. In Git Bash the installer stops with:" },
    { t: "app", caption: "Installer, in Git Bash", fact: "install.gitBash" },
    { t: "p", text: "**Do this.** Open the Ubuntu app and run the commands there. Typing `wsl` in PowerShell opens Ubuntu in the same window, and `wsl` followed by one command runs just that command in Ubuntu ([Microsoft's page](https://learn.microsoft.com/en-us/windows/wsl/install) describes both). Mind the folder. On the test PC, `wsl pwd` typed in a Windows folder printed a path under `/mnt/c/Users/...`, the Windows drive, and `cd ~` moved to the Linux home. So run `cd ~` first, as in [Install](/docs/install/)." },
    { t: "p", text: "If Docker stops by itself, WSL probably stopped: Docker Engine inside WSL only runs while WSL runs. Open an Ubuntu window and start Docker again with `sudo service docker start`." },

    { t: "h2", id: "login-ends", text: "A login ended (token expiry)" },
    { t: "p", text: "**LinkedIn.** The login lasts about 60 days. Settings counts it down, a banner appears from 7 days before the end, and after the end posts due later are paused, not lost. The banner says:" },
    { t: "app", caption: "Banner, before the end", fact: "banner.paused" },
    { t: "p", text: "**Do this.** Press Reconnect LinkedIn on the Connect LinkedIn page: it is one button and a sign-in on linkedin.com. Then each paused post is judged by its own time. One whose time has not come yet goes out at its time. One up to 15 minutes past its time goes out right away. One more than 15 minutes past its time becomes Missed: nothing is sent, and you choose what to do. [More](/docs/connect-linkedin/)." },
    { t: "p", text: "**Bluesky.** Bluesky has no 60-day end: Spectravo renews its two-hour pass by itself. If Bluesky refuses the saved login, the post page says:" },
    { t: "app", caption: "On the post", fact: "bs.rejected" },
    { t: "p", text: "**Do this.** Make a new app password in Bluesky and connect again. [More](/docs/connect-bluesky/)." },

    { t: "h2", id: "keys", text: "Connect says LinkedIn did not accept the Client ID and Secret" },
    { t: "p", text: "**Why.** A wrong paste, or a Client Secret that was replaced on LinkedIn: people report that a regenerated secret makes the old one stop working." },
    { t: "p", text: "**Do this.** Copy both from LinkedIn's Auth tab again, paste them on the Connect page and press Replace keys. The new paste replaces the old one." },

    { t: "h2", id: "too-old", text: "This sign-in link is too old" },
    { t: "app", caption: "The Connect page says", fact: "msg.state" },
    { t: "p", text: "**Do this.** Press Connect again, in the same browser." },

    { t: "h2", id: "installer", text: "The installer stopped with ERROR:" },
    { t: "p", text: "The installer stops before starting anything and prints a sentence that starts with `ERROR:`. The most common ones, as written in the installer:" },
    {
      t: "table",
      head: ["You see", "Do this"],
      rows: [
        [fact("install.noDocker"), "Install Docker first: step 1 under macOS or step 1 under Linux in [Install](/docs/install/)."],
        [fact("install.noWslDocker"), "You are in Ubuntu on Windows, and Docker is not in it yet. Install Docker inside Ubuntu: step 2 under Windows 11 in [Install](/docs/install/). Then open a NEW Ubuntu window and run the installer again. (The installer also names Docker Desktop's WSL integration; that way is untested.)"],
        [fact("install.dockerStopped"), "Start it. Linux: `sudo systemctl start docker`. Docker Engine inside WSL: `sudo service docker start`. Docker Desktop: open it and wait until it says it is running."],
        [fact("install.permission"), "Linux: `sudo usermod -aG docker \"$USER\"`, then log out and in."],
        [fact("install.portBusy"), "Run the command the installer prints, or use the next port, as it says."],
        [fact("install.portWindows"), "WSL only: a Windows program holds the port. Close it, or use the next port."],
        [fact("install.gitBash"), "Open Ubuntu (WSL) instead."],
      ],
    },
    { t: "p", text: "The installer is safe to run again: it keeps your data and your key. On an older install it also moves `APP_BASE_URL` to 127.0.0.1 (see [Where to run it](/docs/where-to-run/)). The full list is in [docs/install.md](repo:docs/install.md)." },

    { t: "h2", id: "lost-env", text: "I lost my .env" },
    { t: "p", text: "The key in `.env` locks your saved logins. Without it they cannot be read again, and you would reconnect your accounts. If the whole file is gone, put your backup back in the folder and run `sh install.sh` again. Without it the installer stops and says, among other lines:" },
    { t: "app", caption: "Installer", fact: "sh.noKey" },
    { t: "app", caption: "and", fact: "sh.putBack" },
    { t: "p", text: "Do not run `docker compose down -v` to start fresh unless you mean to: it deletes the database, with all your posts." },
  ],
};
