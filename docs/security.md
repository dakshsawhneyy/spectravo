# Spectravo security notes (what is built, how to check it, how to get out of a lockout)

This file is for the person who runs Spectravo. It says what protects the login, in plain words, with the numbers, and how to
recover when the protection locks **you** out. The code is public: nothing here depends on it being secret.
Report a vulnerability as described in `docs/SECURITY.draft.md` (draft, not yet `SECURITY.md`).

## Login rate limiting

Every sign-in attempt is counted in three buckets (window: the last **15 minutes**) before the password is looked at:

| Bucket | What it counts | Cap |
|---|---|---|
| pair | this email typed from this address | **5** |
| account | this email typed from anywhere | **20** |
| ip | this address, whatever email it types | **30** |

* A full bucket refuses the next attempt **without checking the password** (so a lockout cannot be used to test passwords, and
  the right password is refused too while locked). The screen says "Too many sign-in attempts. Wait about N minutes".
* A refused attempt is not counted, so hammering a locked login does not make the lock longer. The lock ends when the oldest counted
  attempt is 15 minutes old.
* A correct password forgets that email's pair and account failures.
* Same answer for "no such email" and "wrong password", at the same attempt number, and the password hash is computed either way
  (so the time does not tell them apart). Buckets are keyed by what was typed, never by whether the account exists.
* State lives in the database table `login_attempts` (hashes only: no email and no address in plain text). A restart does not reset it.
  Rows older than an hour are deleted on the next attempt.
* Why three buckets: someone typing your email from another address fills the *account* bucket (20) but not your own *pair* bucket
  (5 tries from your usual address). **The honest limit:** an attacker who spreads 20 failures per 15 minutes over many addresses
  keeps the account bucket full, and then nobody can start a **new** sign-in until the attack stops (browsers that are already
  signed in keep working). Same for 30 failures from one address when you sign in from that same address.

### The address, and `TRUSTED_PROXY_HOPS`

`X-Forwarded-For` is written by whoever sent the request, so the app **ignores it by default**. Without a proxy in front, all
requests share one address (`unknown`) and the ip bucket works as a **global brake: 30 failed sign-ins per 15 minutes in total**.
If you run Spectravo behind a reverse proxy you control (Caddy, nginx, Traefik), set `TRUSTED_PROXY_HOPS=1` in `.env` (the number of
proxies in front). The address is then the last entry of `X-Forwarded-For`, the one your proxy appended. Your proxy must **append**
the real client address (nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`; Caddy does this by default).
Set it too high and a client can pick its own address; set it to 0 behind a proxy and everybody shares one bucket.
IPv6 addresses count as their `/64`.

### Recovery from a lockout (you are the owner and locked yourself out)

1. **Wait.** The lock ends by itself, at most 15 minutes after the last counted attempt. Nothing is permanent.
2. **Clear the counters now** (on the machine that runs Spectravo, from the folder with `docker-compose.yml`):

   ```sh
   docker compose exec postgres psql -U spectravo -d spectravo -c "truncate login_attempts"
   ```

   This only forgets failed attempts. It does not change your password or any data.
3. If you **forgot the password**: there is no email reset in v1 and no reset command yet (planned, see "Forgot the password" at the
   end of this file). Your posts are not touched by any of this.

## Forgot the password

Not built yet. There is no email service in Spectravo, so there is no "send me a reset link". The planned self-host answer is a command
you run on the machine that hosts it (it needs access to the database, which is the same trust as owning the box). Until then the
only way back in is to change the hash by hand in the database, which needs a hash made by `hashPassword` in `src/lib/auth.ts`.
