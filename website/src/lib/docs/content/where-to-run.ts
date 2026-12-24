import { fact } from "../app-facts";
import type { DocPage } from "../types";
import { docPageInfo } from "../pages";

export const WHERE_TO_RUN: DocPage = {
  ...docPageInfo("where-to-run"),
  lead: "Spectravo runs on a computer you control. This page says which computer, how to reach it, and the one setting that must match the address in your browser.",
  blocks: [
    { t: "h2", id: "laptop", text: "On your laptop: the simple way" },
    { t: "p", text: "Install it on the computer you use every day (see [Install](/docs/install/)) and open http://127.0.0.1:3000 on that same computer. It posts while the computer is awake and Docker is running." },
    { t: "p", text: "If the computer sleeps through a post's time, nothing is sent while it sleeps. Once Spectravo is running again, a post that is up to 15 minutes past its time still goes out, late. A post more than 15 minutes past its time is marked **Missed** and is not sent late: it shows as Missed when you open Spectravo, and its page says \"Post it now, or pick a new time.\" The 15 minutes are counted from the time the post is next due: a post that failed once and is waiting to try again counts from that new try's time, not from its first time. For posts at 3 a.m. with the lid closed, use a server." },
    { t: "p", text: "**Nothing tells you by default.** On a fresh install Settings says this:" },
    { t: "app", caption: "Settings says", fact: "alerts.off" },
    { t: "p", text: `The Alerts box on the home page carries the second sentence: "${fact("alerts.home")}" So a Missed post waits until you open Spectravo and look. To get a message on your phone or in Discord, set up an alert. Settings says how:` },
    { t: "app", caption: "How to turn them on", fact: "alerts.turnOn" },
    { t: "p", text: "[The README](repo:README.md) has the steps. To restart after changing `.env`, run `docker compose up -d` in the folder where you installed Spectravo. A message can only be sent while Spectravo is running, so after a sleep it comes when the computer wakes and Spectravo finds the post missed." },

    { t: "h2", id: "server", text: "On a server (a VPS), through an SSH tunnel" },
    { t: "p", text: "Spectravo listens on `127.0.0.1` only. That address means this very computer, so from another computer `http://your-server:3000` does not work. This is on purpose: the sign-in is basic. Failed sign-ins are rate limited, but there is no password reset and the page is plain http, not https." },
    { t: "p", text: "An **SSH tunnel** carries your computer's port 3000 over a secure connection to the server's port 3000, so the server's Spectravo looks like it is running on your own computer. When Spectravo blocks Connect because the address is a public one (see the box below), its own Connect page shows these three lines:" },
    {
      t: "steps",
      items: [`On your computer, run \`${fact("ssh.1")}\` and keep it open.`, `${fact("ssh.2")}.`, `${fact("ssh.3")}.`],
    },
    {
      t: "note",
      tone: "untested",
      title: "A server install has not been run",
      text: "Installing on a plain Linux machine or server is untested (see [Install](/docs/install/)), and so is the tunnel on a real server. The three lines are the app's own, and the app's address rules (below) are tested with fakes, but nobody has run this end to end.",
    },
    {
      t: "note",
      tone: "careful",
      title: "Connect is blocked on a public address",
      text: `If \`APP_BASE_URL\` is an address on the internet instead of 127.0.0.1 or localhost, the Connect pages refuse to work and say: "${fact("msg.nonLoopback")} ..." and "${fact("msg.sshBelow")}". A setting \`M5_ALLOW_NON_LOOPBACK=1\` in \`.env\` lifts the block; in the project's own notes ${fact("doc.override")}. These pages do not walk you through it.`,
    },

    { t: "h2", id: "two-sites", text: "127.0.0.1 and localhost are two different sites" },
    { t: "p", text: "Both names lead to your own computer, but a browser treats them as two sites. It keeps your Spectravo sign-in for one of them only. Sign in at `http://127.0.0.1:3000`, then open `http://localhost:3000`, and you are signed out. Spectravo's notes say it plainly: your sign-in belongs to one address, and localhost and 127.0.0.1 count as two." },
    { t: "app", caption: "When the address you opened is not the one Spectravo expects, the Connect page says", fact: "msg.originMismatch" },
    { t: "p", text: "The page then offers a link that changes only the host (\"Open this page at ...\"). Use it and sign in once more. The same goes for the port: `127.0.0.1:3000` and `127.0.0.1:3100` are two different addresses." },

    { t: "h2", id: "base-url", text: "APP_BASE_URL must match the address you open" },
    { t: "p", text: "`APP_BASE_URL` is a line in your `.env` file. It is the one address Spectravo gives LinkedIn (and later X) to send you back to after you press Allow. Spectravo adds a fixed ending, so on a normal install the address LinkedIn must know is:" },
    { t: "code", lines: ["http://127.0.0.1:3000/api/oauth/linkedin/callback"] },
    {
      t: "list",
      items: [
        "**A new install sets it for you.** The installer writes `APP_BASE_URL=http://127.0.0.1:` plus your port in `.env`, and prints \"Open Spectravo at ...\" with the same address.",
        "**It is never guessed.** If it is empty, the Connect page stops and says: \"APP_BASE_URL is not set.\" A silent default would register the wrong address with the platform.",
        "**You must open Spectravo at that same address**: same name (127.0.0.1 or localhost) and same port.",
        "**Change it, then restart.** `.env` is only read when Spectravo starts. In the folder where you installed it, run `docker compose up -d`.",
        "**If you saved your keys first and then changed it**, the Connect page says the address has changed and stays blocked until you update it in LinkedIn and tell Spectravo so.",
        `**An older install** used \`http://localhost:<port>\`. It keeps working as it is; nothing changes by itself. **If you run the installer again**, it changes that line to \`http://127.0.0.1:<port>\` and says: "${fact("sh.signInOnce")}" Do that: open the new address and sign in again. If you had already saved your LinkedIn keys, add the new address to LinkedIn's list too, then tell Spectravo with the button on its Connect page that starts "I updated it in": the old address no longer matches, and Connect stays blocked until you do both. The installer moves only its own default forms: \`http://localhost:3000\`, \`http://localhost:\` plus your port, and \`localhost\` or \`127.0.0.1\` on the port the install used before. An address you wrote yourself is kept as it is.`,
      ],
    },
    { t: "p", text: "The platform side must match too: the address in LinkedIn's list has to be written exactly like this, with the same host and the same port. See [Connect LinkedIn](/docs/connect-linkedin/) and [troubleshooting](/docs/troubleshooting/)." },
  ],
};
