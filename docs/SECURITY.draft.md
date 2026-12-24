<!--
DRAFT: NOT PUBLISHED. Do not move to the repo root until Daksh has decided every [DAKSH TO ...] gap below.
(S-184 item 5, rewrite of the S2a draft; text source: work/builder/m5-design.md section 17.7, plus what the app really does today in docs/security.md.)

Decisions that are Daksh's and are left as gaps on purpose:
  1. [DAKSH TO SET EMAIL]: a security contact address, or "GitHub private reporting only" (then delete the email line).
  2. [DAKSH TO DECIDE] x3: how fast we acknowledge, how fast we answer with a fix or plan, and how long we ask reporters to wait before publishing.
     No number is promised in this draft: a promise nobody keeps is worse than none.
  3. The safe-harbour paragraph: wording needs a lawyer's review; Daksh decides.
  4. Whether the public website (if it is built from this repository) is in scope.
Before publishing: switch ON "Private vulnerability reporting" in the repository's Security settings (Settings > Code security), or the first
link below is dead. To publish: git mv docs/SECURITY.draft.md SECURITY.md, delete this comment, fill the gaps, link it from the README.
No real email address is in this file on purpose.
-->

# Security policy

Spectravo stores logins for people's social accounts, so we take security reports seriously. It is a small open-source project;
everything below is **best effort**.

## Supported versions

| Version | Supported |
|---|---|
| The `main` branch (no tagged release exists yet) | Yes: fixes land here |
| Anything else (old commits, forks, modified copies) | No |

Once releases are tagged this table becomes: the latest release and `main`. Self-hosted installs send nothing home, so you only learn of a fix by
watching this repository's security advisories and updating (`git pull`, then `sh install.sh`).

## Reporting a vulnerability

**Please do not open a public issue, discussion or pull request for a security problem.** Report it privately, in either way:

1. **GitHub private vulnerability reporting (preferred):** the "Report a vulnerability" button on the **Security** tab of this repository. Only the
   maintainers can see the report, and we can work on a fix with you inside the advisory.
2. **Email:** [DAKSH TO SET EMAIL]. (Do not put real tokens, passwords or other people's data in the mail.)

Please include: what you found, the steps to reproduce it (a request, a screenshot or a short script is ideal), which commit or version you tried,
how you run Spectravo (Docker compose or `npm run dev`, behind a proxy or not), and what you think an attacker gains.

**Never include a real token, password, `ENCRYPTION_KEY` or anyone's private data.** Use the fake credentials of the test suite or your own throwaway
accounts. If you find a **real secret** in this repository or its history, tell us privately: we rotate it first (removing it from history does not
un-leak it).

## What to expect

- We acknowledge your report within [DAKSH TO DECIDE: number of days].
- We send you a fix, or a written plan with a date, within [DAKSH TO DECIDE: number of days].
- Fixes are published as a GitHub Security Advisory and in the release notes. We credit you if you want to be named, and keep your name out if you do not.
- Please give us time before you publish details: [DAKSH TO DECIDE: how long we ask for, and whether we name a disclosure date].
- We do not run a paid bug bounty and cannot promise a reward.

## Scope

**In scope**

- The code in this repository: the web app, the worker, the migrations and the scripts.
- The official `install.sh`, `Dockerfile` and `docker-compose.yml`, and what the documentation (`docs/security.md`) says they protect.
- Examples we care about: signing in without the password or the 2FA code; reading or changing another person's data (hosted mode, later); getting a stored
  token or key out in plain text (database, logs, alerts, the browser); posting to a connected account without the owner's action; getting round the CSRF check,
  the Host check, the sign-in limits or the session rules; a flaw in how OAuth state, PKCE or the callback are handled; an injection or a script that runs in the app.
- [DAKSH TO DECIDE: is the public website, if it is built from this repository, in scope?]

**Out of scope**

- Running Spectravo on the public internet without a reverse proxy, TLS and the settings in `docs/security.md` (`APP_BASE_URL`, `TRUSTED_PROXY_HOPS`).
  Supported setups are your own machine, an SSH tunnel to it, or behind a proxy you control.
- Anything that needs someone to already have **root, Docker or database access on the host**, or a copy of your `.env` / `ENCRYPTION_KEY`.
  (That person owns the install; `docs/recovery.md` is the same power, documented.) A lost `ENCRYPTION_KEY` is a reconnect, not a vulnerability.
- Weaknesses in X, LinkedIn, Bluesky, GitHub, Docker or any other third-party service or dependency itself. (A way we **use** one wrongly is in scope.)
- A fork or modified copy that we do not publish; social engineering of the maintainers or users; physical access to a machine.

## What we do not accept

These reports are closed without a reward or a fix, unless you show a real impact:

- Output of an automated scanner pasted without a working proof of impact for Spectravo.
- Missing or "weak" headers, cookie flags or TLS settings that have no attack behind them (the headers we send are listed in `docs/security.md`).
- Behaviour that is **documented as a known limit**: for example that, without a proxy, a stranger who keeps guessing can keep new browsers out of the sign-in
  (`docs/security.md`, "Login rate limiting"), that there is no email password reset in v1, that 2FA is off until the owner switches it on.
- Denial of service by sheer volume of requests; brute force that the sign-in limits already count; clickjacking or CSRF on a page with no state change.
- "Self-XSS" that needs the victim to paste code into their own console; open redirects that stay inside the app; missing rate limits on read-only pages.
- Vulnerabilities in a dependency that cannot be reached from Spectravo (the audit notes in `docs/security.md` say which).
- Reports about version numbers, banners or the existence of public files in this open-source repository.
- Spam, test messages to our own accounts, or any request to disclose or delete data of people who are not you.

## Good-faith research (safe harbour)

[DAKSH TO DECIDE: needs a lawyer's review before publishing. Proposed shape, not final wording: "If you follow this policy, test only against an installation you own
or that you have the owner's written permission to test, do not access or keep other people's data, do not degrade the service for others and give us the time above before
disclosing, we will treat your research as authorised and will not start or support legal action against you for it." No promise is made on behalf of third parties
(GitHub, X, LinkedIn, Bluesky) or of other people's installations.]
