# Connecting LinkedIn (the wizard)

What the screen at `/connect/linkedin` does, what it checks before you press Connect, and what it does **not** know. Written for the person
running Spectravo, in plain words.

## The address (APP_BASE_URL)

Spectravo tells LinkedIn to send you back to **one address**, written exactly the same everywhere:

    <APP_BASE_URL>/api/oauth/linkedin/callback        e.g. http://127.0.0.1:3000/api/oauth/linkedin/callback

- **New installs** (`sh install.sh` on a fresh copy) write `APP_BASE_URL=http://127.0.0.1:<port>` in `.env` and print "Open Spectravo at ...".
- **`APP_BASE_URL` is never guessed.** If it is not set, the wizard asks you to set it and shows no callback address.
- **You must open Spectravo at that same address.** Your sign-in belongs to one address (`localhost` and `127.0.0.1` count as two). If the page
  you are looking at is on another address, **Connect is blocked** and the page says so, with a link that changes only the host.
- **Install from before this change** (it uses `http://localhost:<port>`): nothing changes by itself. The wizard shows three lines to copy if you
  want to switch (edit `APP_BASE_URL=` in `.env`; run `docker compose up -d`; open the new address and sign in once more). Running
  `sh install.sh` again changes only the exact old default and prints one line saying so; a value you chose is kept.
- **Changed `APP_BASE_URL` after saving your keys?** The wizard says the callback changed and **Connect stays blocked** until you tell it you
  updated the address in LinkedIn ("I updated it in LinkedIn").
- **A server on the internet** (an `APP_BASE_URL` that is not `127.0.0.1` or `localhost`): Connect is blocked, because Spectravo's own login is
  basic: failed sign-ins are rate limited (see [security.md](security.md), "Login rate limiting"), but there is no password reset. Use an SSH
  tunnel (three lines are on the page). `M5_ALLOW_NON_LOOPBACK=1` in `.env` lifts the block;
  it means "I accept a basic login on a public address".

**Not confirmed yet (UNKNOWN):** whether LinkedIn accepts a `127.0.0.1` address in its redirect list, or only
`localhost`. The first live check (18 Dec 2026) did not record it. The wizard says so in step 5 and does not promise either; the first real connect will show it.

## The eight steps

Company Page, create the app, verify it, add the two products (Share on LinkedIn; Sign In with LinkedIn using OpenID Connect), paste the callback
address, paste the Client ID and Client Secret, press Connect, read the checklist. The steps live in `src/wizard/linkedin.steps.ts` as plain data
(title, goal, clicks, "if you see" lines, a screenshot slot). Every button name is **from LinkedIn's documentation and reports, not yet walked**:
each step says so on screen until a person has clicked through it and the step's `lastWalked` date is filled in.

- Spectravo **asks LinkedIn for** exactly `openid profile w_member_social`. Nothing else (no email, no posting as a Page). That is a different thing
  from the scope list on LinkedIn's Auth tab: step 5 only says that list **must include** those three. It may also show `email` (LinkedIn's
  documentation says it comes with the sign-in product); that is fine, because Spectravo never asks for it. Never remove the sign-in product to
  get rid of it: without it LinkedIn refuses the connect. What the Auth tab really lists has **not** been recorded in a live check (UNKNOWN).
- **Check what I pasted** only looks at what you typed (empty, spaces, quotes, very short, the same text in both boxes). It never contacts LinkedIn
  and never repeats your secret. Your keys are only tried when you press Connect.
- **Save keys / Replace keys** refuses only what it can see in the two boxes: empty, a space, a quote, far too long, or the same text in both boxes
  (it says so in a plain sentence and saves nothing). It does **not** try to tell a swapped paste (the secret in the Client ID box): what a real
  LinkedIn or X key looks like is **not recorded (UNKNOWN)**, and a rule built on the keys already saved trapped the person who had saved a swap
  (S-175 N1). Whatever is pasted is saved; if Connect says the keys are not accepted, paste them again, the new paste replaces the old one. It also
  works after `ENCRYPTION_KEY` was changed (the old secret is never read when saving).
- The saved **Client ID is never shown back**: the box says only how many characters it has ("saved: 14 characters"), not a single character of
  it, because a swapped save holds the Client Secret in that box. The Client Secret is never shown at all.
- Screenshot slots (`public/wizard/li-01-company-page.png` ... `li-06-client-id-secret.png`) show a grey box with a description until a file exists.
  No real screenshot is in the repo. Rules for adding one: no key, no secret, no email and no name in the frame; the key page is a redrawn mock-up, never a real capture.

## The countdown and the banner

LinkedIn gives a login that lasts **about 60 days** (from LinkedIn's documentation; the live check did not record the number) and, as far as we
know, no way for Spectravo to renew it by itself. So Settings shows, for LinkedIn:

    Connected as <name>. Login ends in 41 days (Mon, 1 Feb 2027, 14:20 IST). You can reconnect any time with one button.

- **Amber** from 7 days left; **red** from 1 day left (the colours follow the exact time left); after the end, **"Login ended"** with a **Reconnect
  LinkedIn** button and the number of posts waiting paused. The date is in your time zone (Settings), with the zone named. The words follow the
  calendar in that zone, so the count always agrees with the date beside it: "ends in 5 days", "ends tomorrow", "ends today", never "in 1 day" for a
  date that is tomorrow.
- A **banner** on every signed-in page says the same from 7 days before the end and after it. It only displays. The push alert (ntfy/Discord) is a
  separate, later item (C1). What happens to posts when the login ends (paused, resumed or Missed, never sent late) is in `src/lib/connection-expiry.ts`.
