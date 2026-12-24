// Every sentence of the app that a docs page quotes or leans on, in ONE list, with the file it comes from.
// The docs pages read their quotes from here (`fact(id)`), and src/lib/docs/app-facts.test.ts checks each `text` still exists in that file
// (in the working tree if the file is there, else in the commit the docs were written against). So a page cannot quote words the app
// does not say, and when the app's words change the test fails and says which page to update.
//
// `file` is a path from the repository root. `text` is matched after collapsing white space, and after the escapes of a TypeScript string
// (\" and \') and the HTML entities of a .tsx file (&gt; &lt; &amp; &#x27;) are undone, so a sentence that wraps over two lines still matches.
// `absent` facts say a thing is NOT in a file (for example: no X provider yet).
export const DOCS_WRITTEN_AGAINST = { commit: "44310de", branch: "main", date: "24 Dec 2026" } as const;

export type AppFact = { id: string; file: string; text: string } | { id: string; file: string; absent: RegExp; why: string };

export const APP_FACTS: readonly AppFact[] = [
  // ---- README.md ----
  { id: "readme.oneLine", file: "README.md", text: "curl -fsSL https://raw.githubusercontent.com/dakshsawhneyy/spectravo/main/install.sh | sh" },
  { id: "readme.needs", file: "README.md", text: "You need Docker with Compose 2.24 or newer, plus `curl` (and `git`, which the one-line install uses to download Spectravo). No Node, no manual key step." },
  { id: "readme.wsl", file: "README.md", text: "On Windows, run it inside Ubuntu (WSL2), in your Linux home folder (`cd ~` first), not in PowerShell or Git Bash." },
  { id: "readme.timing", file: "README.md", text: "A first install took 19 to 65 seconds there once Docker's base images were downloaded (118 seconds to build from nothing)" },
  { id: "readme.tested", file: "README.md", text: "Windows 11 + WSL2 + Ubuntu with Docker Engine 29.1.3 and Compose 2.40.3" },
  { id: "readme.untested", file: "README.md", text: "**Untested:** Docker Desktop (Windows or Mac), macOS," },
  { id: "readme.notSupported", file: "README.md", text: "**Not supported:** PowerShell, cmd and Git Bash (no Windows-native installer exists)." },
  { id: "readme.port", file: "README.md", text: "cd spectravo && SPECTRAVO_PORT=3001 sh install.sh" },
  { id: "readme.second", file: "README.md", text: "COMPOSE_PROJECT_NAME=spectravo2 SPECTRAVO_PORT=3001 sh install.sh" },
  { id: "readme.backup", file: "README.md", text: "**Back up `.env`**: if you lose the key, saved account tokens cannot be decrypted (you would reconnect your accounts)." },
  { id: "readme.localOnly", file: "README.md", text: "The app listens on `127.0.0.1` only, because the login is basic" },
  { id: "readme.rateLimited", file: "README.md", text: "failed sign-ins are rate limited (see [docs/security.md](docs/security.md)), but there is no password reset and the page is plain http, not https." },
  { id: "readme.missed", file: "README.md", text: "it still posts up to 15 minutes late" },
  { id: "readme.downV", file: "README.md", text: "Stop everything and delete the database volume: `docker compose down -v`." },
  { id: "readme.renew", file: "README.md", text: "Spectravo could not renew the Bluesky login right now (`refresh_*`)" },
  { id: "readme.aborted", file: "README.md", text: "Bad content and rejected logins are never retried." },

  // ---- docs/install.md ----
  { id: "install.healthy", file: "docs/install.md", text: "{\"ok\":true,\"db\":\"up\"}" },
  { id: "install.wslInstall", file: "docs/install.md", text: "Open PowerShell once and type `wsl --install`, then restart Windows" },
  { id: "install.ubuntuPkgs", file: "docs/install.md", text: "sudo apt-get update && sudo apt-get install docker.io docker-compose-v2" },
  { id: "install.usermod", file: "docs/install.md", text: "sudo usermod -aG docker \"$USER\"" },
  { id: "install.startDocker", file: "docs/install.md", text: "`sudo service docker start`" },
  { id: "install.browser", file: "docs/install.md", text: "**Open <http://127.0.0.1:3000>** in your normal Windows browser." },
  { id: "install.mnt", file: "docs/install.md", text: "**Keep the folder in your Linux home (`~`), not under `C:` (`/mnt/c/...`).**" },
  { id: "install.wslStops", file: "docs/install.md", text: "**Docker Engine inside WSL only runs while WSL runs.**" },
  { id: "install.portBusy", file: "docs/install.md", text: "Port 3000 is already in use by another program." },
  { id: "install.portWindows", file: "docs/install.md", text: "Port 3000 is already in use by a program on Windows." },
  { id: "install.dockerStopped", file: "docs/install.md", text: "Docker is installed but not running." },
  { id: "install.noDocker", file: "docs/install.md", text: "Docker is not installed (no 'docker' command found)." },
  { id: "install.noWslDocker", file: "install.sh", text: "Docker is not available inside WSL (no 'docker' command found)." },
  { id: "install.permission", file: "docs/install.md", text: "Docker is installed, but your user is not allowed to talk to it." },
  { id: "install.gitBash", file: "docs/install.md", text: "This is Git Bash on Windows, and there is no Docker here." },
  { id: "install.macUntested", file: "docs/install.md", text: "**Untested**: nobody has run this on a Mac." },
  { id: "install.linuxUntested", file: "docs/install.md", text: "## Linux (untested as a plain machine)" },
  { id: "install.error", file: "docs/install.md", text: "The installer stops with a sentence that starts with `ERROR:`" },
  { id: "install.removeDown", file: "docs/install.md", text: "`docker compose down` stops it and keeps your data. `docker compose down -v` stops it and **deletes the database**." },
  { id: "install.vpn", file: "docs/install.md", text: "**Spectravo listens on `127.0.0.1` only**: you open it on the same computer." },

  // ---- install.sh ----
  { id: "sh.backup", file: "install.sh", text: "BACK UP .env now. It holds the key that locks your saved social-account tokens." },
  { id: "sh.openAt", file: "install.sh", text: "Open Spectravo at %s" },
  { id: "sh.alreadyInstalled", file: "install.sh", text: "Spectravo is already installed in $other_dir." },
  { id: "sh.baseUrl", file: "install.sh", text: "APP_BASE_URL is the one address the Connect pages and the alert links use." },
  { id: "sh.waitName", file: "install.sh", text: "SPECTRAVO_WAIT_SECONDS  how long to wait for the app to come up (default 180)" },
  { id: "sh.portName", file: "install.sh", text: "SPECTRAVO_PORT          host port for the web app (default 3000). Saved in .env, so it sticks." },
  { id: "sh.noKey", file: "install.sh", text: "A new key would not open the saved tokens in that database." },
  { id: "sh.putBack", file: "install.sh", text: "Put your old .env back (the one you backed up), then run this again." },
  { id: "sh.secondFolder", file: "install.sh", text: "To make a second copy, run it in a different folder." },
  { id: "sh.safeTwice", file: "install.sh", text: "Every step is safe to run twice." },
  { id: "sh.signInOnce", file: "install.sh", text: "Open Spectravo at the new address and sign in once more." },
  { id: "sh.baseKept", file: "install.sh", text: "APP_BASE_URL is already set in .env: keeping it." },
  { id: "sh.oldDefaults", file: "install.sh", text: "http://localhost:3000 | http://localhost:3000/ | http://127.0.0.1:3000/ | \"http://localhost:$eab_port\"" },
  { id: "sh.prevPort", file: "install.sh", text: "\"http://localhost:$eab_prev\" | \"http://127.0.0.1:$eab_prev\"" },
  { id: "sh.keyNever", file: "install.sh", text: "The key is never printed and an existing key is never replaced." },

  // ---- docker-compose.yml ----
  { id: "compose.bind", file: "docker-compose.yml", text: "- \"127.0.0.1:${SPECTRAVO_PORT:-3000}:3000\"" },

  // ---- the sign-in and the address (src/lib/oauth, src/wizard) ----
  { id: "ssh.1", file: "src/lib/oauth/origin.ts", text: "ssh -L 3000:127.0.0.1:3000 you@your-server" },
  { id: "ssh.2", file: "src/lib/oauth/origin.ts", text: "Open http://127.0.0.1:3000 in the browser on YOUR computer" },
  { id: "ssh.3", file: "src/lib/oauth/origin.ts", text: "Keep APP_BASE_URL=http://127.0.0.1:3000 in .env on the server" },
  { id: "origin.override", file: "src/lib/oauth/origin.ts", text: "M5_ALLOW_NON_LOOPBACK" },
  { id: "origin.never", file: "src/lib/oauth/origin.ts", text: "Unset is NOT replaced by a default: a silent default would register the wrong callback." },
  { id: "msg.originMismatch", file: "src/lib/oauth/messages.ts", text: "You opened Spectravo at one address, but the platform must call back to another. Your login only exists on the address you signed in at." },
  { id: "msg.noBaseUrl", file: "src/lib/oauth/messages.ts", text: "APP_BASE_URL is not set. Set it in your .env file (for example http://127.0.0.1:3000), restart Spectravo, and come back." },
  { id: "msg.badBaseUrl", file: "src/lib/oauth/messages.ts", text: "APP_BASE_URL is not a plain web address (like http://127.0.0.1:3000, with no path). Fix it in your .env file and restart Spectravo." },
  { id: "msg.login", file: "src/lib/oauth/messages.ts", text: "Sign in to Spectravo in this same browser, then press Connect again." },
  { id: "msg.state", file: "src/lib/oauth/messages.ts", text: "This sign-in link is too old, was already used, or was opened in another browser. Start again." },
  { id: "msg.keys", file: "src/lib/oauth/messages.ts", text: "did not accept the Client ID and Secret. Check what you pasted, save them again and try again." },
  { id: "msg.callbackChanged", file: "src/lib/oauth/messages.ts", text: "Connect stays blocked until you do, because a callback that does not match is refused." },
  { id: "msg.unavailable", file: "src/lib/oauth/messages.ts", text: "is not available in this version of Spectravo yet." },
  { id: "msg.wrongAccount", file: "src/lib/oauth/messages.ts", text: "Sign in as the connected account (switching account is not possible yet)." },
  { id: "msg.nonLoopback", file: "src/lib/oauth/messages.ts", text: "Spectravo is set up to be reached from the internet" },
  { id: "msg.sshBelow", file: "src/lib/oauth/messages.ts", text: "Use the SSH tunnel below" },
  { id: "restart.help", file: "src/wizard/address-note.ts", text: "To restart Spectravo after changing .env, run this in the folder where you installed it: docker compose up -d" },

  // ---- Bluesky ----
  { id: "bs.where", file: "src/app/page.tsx", text: "Create one in Bluesky: Settings > Privacy and security > App passwords. Spectravo checks it right now and keeps only the login tokens, encrypted. The app password itself is not stored." },
  { id: "bs.handlePlaceholder", file: "src/app/page.tsx", text: "Handle, e.g. you.bsky.social" },
  { id: "bs.pwPlaceholder", file: "src/app/page.tsx", text: "App password (not your main password)" },
  { id: "bs.button", file: "src/app/page.tsx", text: "Connect Bluesky" },
  { id: "bs.firstVisit", file: "src/app/page.tsx", text: "First visit: create your account. It is the only one this Spectravo will have. The email is just your login name; nothing is ever sent to it." },
  { id: "bs.password10", file: "src/app/page.tsx", text: "Use a password of at least 10 characters." },
  { id: "bs.badCredentials", file: "src/providers/bluesky.ts", text: "Bluesky did not accept that handle and app password. Check both (the handle looks like name.bsky.social) and try again." },
  { id: "bs.mainPassword", file: "src/providers/bluesky.ts", text: "That looks like your main Bluesky password, which Spectravo will not accept. Create an app password in Bluesky (Settings > Privacy and security > App passwords) and paste that instead." },
  { id: "bs.needsCode", file: "src/providers/bluesky.ts", text: "Bluesky asked for an email sign-in code. Use an app password instead: app passwords skip that step." },
  { id: "bs.rateLimited", file: "src/providers/bluesky.ts", text: "Bluesky is limiting sign-in attempts right now. Wait a few minutes and try again." },
  { id: "bs.unreachable", file: "src/providers/bluesky.ts", text: "Could not reach Bluesky (no answer within 12 seconds, or the network is down). Nothing was saved. Try again in a moment." },
  { id: "bs.twoHours", file: "src/providers/bluesky.ts", text: "renew the 2-hour access token" },
  { id: "bs.rejected", file: "src/providers/bluesky-errors.ts", text: "Bluesky rejected the saved login. Nothing was posted. Reconnect Bluesky with a new app password and try again." },
  { id: "bs.noCountdown", file: "src/lib/connections-countdown.ts", text: "Bluesky renews itself and X has a refresh token: no countdown for them." },

  // ---- LinkedIn ----
  { id: "li.walkedLabel", file: "src/app/connect/connect-page.int.test.ts", text: "From LinkedIn's docs and reports, not yet walked" },
  { id: "li.walkedTemplate", file: "src/wizard/wizard-model.ts", text: "`From ${name}'s docs${name === \"LinkedIn\" ? \" and reports\" : \"\"}, not yet walked: a button may be called something else.`" },
  { id: "li.email", file: "src/wizard/linkedin.steps.ts", text: "It may also show email: LinkedIn's documentation says email comes with the sign-in product, and Spectravo never asks for it, so it is fine." },
  { id: "li.company", file: "src/wizard/linkedin.steps.ts", text: "LinkedIn is reported to ask for a Page when you create an app, even if you only post as yourself." },
  { id: "li.companyUse", file: "src/wizard/linkedin.steps.ts", text: "It needs no posts and no followers. Spectravo asks LinkedIn only for permission to post as you, never as the Page." },
  { id: "li.createUrl", file: "src/wizard/linkedin.steps.ts", text: "Open linkedin.com/company/setup/new." },
  { id: "li.developers", file: "src/wizard/linkedin.steps.ts", text: "Open linkedin.com/developers and press Create app." },
  { id: "li.verify", file: "src/wizard/linkedin.steps.ts", text: "People report that LinkedIn lets you add products only after the app is verified by the Page's admin (you)." },
  { id: "li.verify30", file: "src/wizard/linkedin.steps.ts", text: "The link lasts 30 days, according to LinkedIn's documentation." },
  { id: "li.products", file: "src/wizard/linkedin.steps.ts", text: "Request \"Share on LinkedIn\" and \"Sign In with LinkedIn using OpenID Connect\"." },
  { id: "li.noMarketing", file: "src/wizard/linkedin.steps.ts", text: "Do not request Advertising API, Community Management or any Marketing product: Spectravo does not need them." },
  { id: "li.unauthorized", file: "src/wizard/linkedin.steps.ts", text: "LinkedIn refusing the permissions when you connect (it names an \"unauthorized scope\"): a product is missing here. Add both, then press Connect again." },
  { id: "li.redirectBox", file: "src/wizard/linkedin.steps.ts", text: "Under \"Authorized redirect URLs for your app\" add the address from the box below (use the Copy button; it must be identical, even a trailing slash)." },
  { id: "li.scopes", file: "src/wizard/linkedin.steps.ts", text: "It must include openid, profile and w_member_social." },
  { id: "li.unconfirmed", file: "src/wizard/linkedin.steps.ts", text: "We have not yet confirmed whether LinkedIn accepts a 127.0.0.1 address in this box." },
  { id: "li.redirectMismatch", file: "src/wizard/linkedin.steps.ts", text: "LinkedIn's own page about a \"redirect_uri\" that does not match when you connect: the address saved here is not the one in the box below. Spectravo never sees that page." },
  { id: "li.regenerate", file: "src/wizard/linkedin.steps.ts", text: "People report that regenerating the secret makes the old one stop working." },
  { id: "li.keysSecret", file: "src/wizard/linkedin.steps.ts", text: "Do not take a screenshot of the page with the secret on it, and do not paste the secret anywhere except the box below." },
  { id: "li.sixty", file: "src/wizard/linkedin.steps.ts", text: "LinkedIn logins end after a while (about 60 days, according to LinkedIn's documentation; as far as we know Spectravo cannot renew one by itself)." },
  { id: "li.reconnectOne", file: "src/wizard/linkedin.steps.ts", text: "Spectravo shows the date on the Settings page and a banner from 7 days before. Reconnecting is one button." },
  { id: "li.firstPost", file: "src/wizard/linkedin.steps.ts", text: "The first real post is the final test: schedule one for 5 minutes from now and watch for the live ping." },
  { id: "li.thirty", file: "src/wizard/linkedin.steps.ts", text: "export const LINKEDIN_WIZARD: WizardDef = { platform: \"linkedin\", minutes: 30" },
  { id: "li.provider", file: "src/providers/index.ts", text: "linkedin: linkedinProvider," },
  { id: "li.oneAccount", file: "src/wizard/linkedin.steps.ts", text: "Spectravo connects one LinkedIn account." },
  { id: "banner.paused", file: "src/lib/connections-banner.ts", text: "Reconnect before then, or posts due after it will be paused." },
  { id: "banner.carryOn", file: "src/lib/connections-banner.ts", text: "Reconnect to carry on." },
  { id: "banner.amber", file: "src/lib/connections-countdown.ts", text: "export const AMBER_FROM_DAYS_LEFT = 7;" },

  { id: "doc.callbackForm", file: "docs/connect-linkedin.md", text: "<APP_BASE_URL>/api/oauth/linkedin/callback        e.g. http://127.0.0.1:3000/api/oauth/linkedin/callback" },
  { id: "doc.override", file: "docs/connect-linkedin.md", text: "it means \"I accept a basic login on a public address\"" },
  { id: "doc.old", file: "docs/connect-linkedin.md", text: "**Install from before this change** (it uses `http://localhost:<port>`): nothing changes by itself." },
  { id: "doc.countdown", file: "docs/connect-linkedin.md", text: "Login ends in 41 days (Mon, 1 Feb 2027, 14:20 IST)" },
  // what a reconnect does with paused posts (S-287 F2): the rule in the code, the number, the app's own sentence, and main's own test of it
  { id: "resume.rule", file: "src/lib/connection-resume.ts", text: "due in the future, or late by no more than the grace -> `scheduled` again, same text and time, a fresh queue job" },
  { id: "grace.default", file: "src/lib/schedule-policy.ts", text: "Env MISSED_GRACE_MINUTES, default 15." },
  { id: "status.pausedGrace", file: "src/lib/status-words.ts", text: "If it is more than ${grace} minutes past its time by then, it becomes Missed instead" },
  { id: "alerts.off", file: "src/lib/settings-view.ts", text: "Alerts are off. Nothing will tell you when a scheduled post goes out or fails." },
  { id: "due.retry", file: "src/lib/schedule-policy.ts", text: "A scheduled variant's \"due time\" is retry_at when a retry is waiting, otherwise scheduled_at." },
  { id: "due.sql", file: "src/lib/schedule-policy.ts", text: "coalesce(${p}retry_at, ${p}scheduled_at)" },
  { id: "alerts.home", file: "src/app/page.tsx", text: "Nothing will tell you when a scheduled post goes out or fails." },
  { id: "alerts.turnOn", file: "src/lib/settings-view.ts", text: "To turn them on, set NTFY_TOPIC (ntfy) or DISCORD_WEBHOOK_URL (Discord) in the .env file next to Spectravo, then restart it. The README has the steps." },
  { id: "missed.next", file: "src/lib/status-words.ts", text: "Post it now, or pick a new time." },
  { id: "readme.workerDown", file: "README.md", text: "If the **worker itself** is not running, nothing can alert you (the thing that sends alerts is the worker)." },
  { id: "resume.test", file: "src/worker/linkedin-expiry.stack.int.test.ts", text: "5 min late is sent by the real worker; 40 min late is Missed with its alert" },
  { id: "doc.noRemove", file: "docs/connect-linkedin.md", text: "Never remove the sign-in product to get rid of it: without it LinkedIn refuses the connect." },
  { id: "doc.noPush", file: "docs/connect-linkedin.md", text: "The push alert (ntfy/Discord) is a separate, later item (C1)." },
  { id: "doc.cookie", file: "docs/connect-linkedin.md", text: "Your sign-in belongs to one address (`localhost` and `127.0.0.1` count as two)." },
  { id: "msg.keysSaved", file: "src/lib/oauth/messages.ts", text: "Saved. The Client Secret is stored encrypted and is never shown again." },
  { id: "connect.replaceKeys", file: "src/app/connect/[platform]/page.tsx", text: "{app ? \"Replace keys\" : \"Save keys\"}" },
  { id: "connect.secretBox", file: "src/app/connect/[platform]/page.tsx", text: "Client Secret (saved; paste a new one to replace it)" },
  { id: "connect.openAt", file: "src/app/connect/[platform]/page.tsx", text: "Open this page at {new URL(block.appOrigin).host}" },
  { id: "connect.updatedButton", file: "src/app/connect/[platform]/page.tsx", text: "I updated it in {name}" },
  { id: "connect.preview", file: "src/app/connect/[platform]/page.tsx", text: "Show the steps anyway (preview)" },
  { id: "connect.lede", file: "src/app/connect/[platform]/page.tsx", text: "Spectravo posts with your own {name} developer app. Your keys are saved encrypted in your own database." },
  { id: "connect.checkButton", file: "src/components/wizard/check-pasted.tsx", text: "Check what I pasted" },
  { id: "connect.copyButton", file: "src/components/wizard/copy-value.tsx", text: "Copy" },

  // ---- X ----
  { id: "x.notReady", file: "src/wizard/wizard-model.ts", text: "Do not add a card or buy credits yet: connecting ${name} is not ready in this version of Spectravo. The steps below are only a preview of what is coming." },
  { id: "x.unavailable", file: "src/lib/oauth/messages.ts", text: "Connecting ${name} is not available in this version of Spectravo yet." },
  { id: "x.credit", file: "src/wizard/x.steps.ts", text: "X charges per post from prepaid credit. Without credit every post is refused." },
  { id: "x.agreement", file: "src/wizard/x.steps.ts", text: "Accept the developer agreement" },
  { id: "x.console", file: "src/wizard/x.steps.ts", text: "Sign in to the X developer console" },
  { id: "x.spendLimit", file: "src/wizard/x.steps.ts", text: "Add credits and set a spending limit" },
  { id: "x.noProvider", file: "src/providers/index.ts", absent: /^\s*x\s*:/m, why: "no X provider is registered: Connect X cannot work in this version" },
];

const byId = new Map(APP_FACTS.map((f) => [f.id, f]));

/** The exact words of the app for a quote. Throws on an unknown id, so a typo in a page fails the build, not the reader. */
export function fact(id: string): string {
  const f = byId.get(id);
  if (!f) throw new Error(`unknown app fact "${id}"`);
  if (!("text" in f)) throw new Error(`app fact "${id}" says something is absent; it has no words to quote`);
  return f.text;
}

/** The same words, as a quote shown to the reader (the markup of the repository's own files removed: ** around a sentence, back-ticks). */
export function quoted(id: string, fill: Record<string, string> = {}): string {
  return fact(id)
    .replace(/\$\{(\w+)\}/g, (_m, k: string) => {
      if (!(k in fill)) throw new Error(`app fact "${id}" needs a value for \${${k}}`);
      return fill[k];
    })
    .replace(/\*\*/g, "")
    .replace(/`/g, "");
}
