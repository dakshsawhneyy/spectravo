<!--
DRAFT (S-184 item 4). The steps in part 1 and part 2 are documented, runnable today and checked by tests (src/lib/recovery-doc.int.test.ts runs the
hash snippet and the SQL below against a real database). Part 3 is only a PROPOSAL: nothing in it is built, Daksh decides.
-->

# Getting back in: a lost password, lost 2FA codes

Who this is for: **you run Spectravo yourself** and can no longer sign in. Spectravo has no email service, so there is no "send me a reset link".
The way back is on the machine that hosts it: the database belongs to you, and so does the right to change a row in it. Anyone who can run
the commands below can already read everything on that machine, so these steps do not give a stranger anything new; they give **you** the
same power from a terminal. They add **no** sign-in route to the app and weaken nothing in the login.

Your posts, schedule, connected accounts and encryption key are not touched by anything on this page.

Run every command from the folder that holds `docker-compose.yml` (the same place as `docker compose up`). Replace `you@example.com` with the
email you registered with, **in lower case** (Spectravo stores it that way; `select email from users;` shows it, see below).
Not using Docker (`npm run dev` with your own Postgres)? Replace `docker compose exec -T web node` with `node`, and
`docker compose exec -T postgres psql -U spectravo -d spectravo` with `psql "$DATABASE_URL"`.

**Which shell:** the commands are for a POSIX shell: `bash`, `zsh` (the macOS default) or `sh`/`dash` (Debian and Ubuntu's `/bin/sh`), in Linux, macOS Terminal,
**WSL or Git Bash on Windows**. They do **not** work in PowerShell or `cmd.exe` (the `$(...)`, `<<'SQL'` and `unset` below are shell syntax): on Windows open
WSL or Git Bash in the Spectravo folder first. Step B has no `bash`-only parts, on purpose.

## 1. I forgot my password

**A. Check the email** (and that you reach the right database):

```sh
docker compose exec -T postgres psql -U spectravo -d spectravo -c "select email from users"
```

You should see one line (v1 has one account). If it prints no row, this is a fresh database: open the app and create the account instead.

**B. Make a hash of the new password.** The app never stores a password, only a scrypt hash in this exact format
(`scrypt$16384$8$1$<salt>$<key>`, the same as `hashPassword` in `src/lib/auth.ts`). The password is read from the pipe, never put on a command line,
so it does not land in `ps` or in your shell history. The first line is plain POSIX (`printf`, `stty -echo`, `IFS= read -r`: it works in bash, zsh and
dash) and does not echo what you type:

```sh
printf 'New password (10 characters or more): '; stty -echo; IFS= read -r NEWPW; stty echo; echo
HASH=$(printf %s "$NEWPW" | docker compose exec -T web node -e 'const c=require("node:crypto");let p="";process.stdin.setEncoding("utf8").on("data",d=>p+=d).on("end",()=>{if(p.length<10){console.error("Use at least 10 characters.");process.exit(1)}const s=c.randomBytes(16);c.scrypt(p,s,32,{N:16384,r:8,p:1},(e,k)=>{if(e)throw e;console.log("scrypt$16384$8$1$"+s.toString("base64")+"$"+k.toString("base64"))})})')
unset NEWPW
echo "$HASH" | cut -c1-16     # must print: scrypt$16384$8$1
```

**Spaces:** the password is taken exactly as you type it, **spaces at the start or the end included** (`IFS=` keeps them), and the sign-in form does not trim
either: a password typed as `  my words  ` (two spaces each side) must be typed that way in the form. (A line that stops partway, or a terminal that stays
blank after Ctrl+C, can leave typing hidden: run `stty echo`.)

If the last line prints anything else (an error message, nothing), stop: do not continue with an empty `HASH`. (If you do go on, step C refuses it:
`UPDATE 0`, nothing changed.)

**C. Put the hash in the database and end every old session** (one transaction; a session somebody else may hold stops working). The SQL only
accepts a hash of exactly the shape step B makes (`scrypt$16384$8$1$<salt>$<key>`): an empty or garbled `HASH` changes nothing:

```sh
EMAIL=you@example.com
docker compose exec -T postgres psql -U spectravo -d spectravo -v ON_ERROR_STOP=1 -v h="$HASH" -v e="$EMAIL" <<'SQL'
begin;
update users set password_hash = :'h' where email = :'e' and :'h' ~ '^scrypt\$16384\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$';
delete from sessions where user_id in (select id from users where email = :'e') and :'h' ~ '^scrypt\$16384\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$';
commit;
SQL
unset HASH
```

It must print `UPDATE 1` (then `DELETE n`). **`UPDATE 0` means nothing changed**: either the email is not in the database (check it with step A and repeat),
or `HASH` was empty or not a hash (repeat step B and look at its last line).
(The hash is a salted scrypt hash, not the password; it appears for a moment in the process list of the `docker` command, which is fine on a
machine you own and not on a shared one.)

Changing the hash also ends every "known browser" cookie of that account (a database trigger), so after this every browser signs in with the new password only.

**D. Sign in** with the new password. If you are locked out by too many wrong tries (the screen says "Too many sign-in attempts"), clear the counters
once (`docs/security.md`, "Recovery from a lockout", step 3), or wait 15 minutes.

If you have **2FA** switched on and also lost the phone or the recovery codes, do part 2 as well; the password alone does not get past the code.

## 2. I lost my 2FA device or my recovery codes

* **You can still sign in** (you have the authenticator, or one unused recovery code): open **Security**, switch 2FA **off** (password and a code), switch it
  **on** again. The new setup shows 10 fresh recovery codes once. The old ones stop working.
* **You cannot complete the sign-in** (no authenticator, no recovery code): switch 2FA off for your account in the database. This forgets the secret and
  the recovery codes and ends every session; your password still has to be right, and you can set 2FA up again afterwards.

```sh
EMAIL=you@example.com
docker compose exec -T postgres psql -U spectravo -d spectravo -v ON_ERROR_STOP=1 -v e="$EMAIL" <<'SQL'
begin;
update users set totp_secret_enc = null, totp_key_version = null, totp_enabled_at = null, totp_last_step = null where email = :'e';
delete from recovery_codes where user_id in (select id from users where email = :'e');
delete from sessions where user_id in (select id from users where email = :'e');
commit;
SQL
```

It must print `UPDATE 1`. Then sign in with the password and set 2FA up again on the Security page (save the new codes).

**What this means for the security of 2FA, honestly:** 2FA protects the sign-in form, not the machine. Whoever can run these commands on the host can switch it off,
exactly as they could read the database; that is why the host and its Docker access are the thing to protect.

## 3. PROPOSAL, not built: `npm run reset-password`

Parts 1 and 2 are correct but easy to get wrong by hand (a wrong email gives `UPDATE 0`; a hash made with other settings can never match). The smallest
command that removes that is below. **Nothing here is built and no auth flow is added; Daksh decides** (see "Decision" at the end).

**What it would be**

* One file, `scripts/reset-password.ts`, run with `npm run reset-password` on the host (the same way as `npm run db:migrate`: `tsx`, reads `.env`),
  and the same code bundled into the image next to `dist/worker.mjs` so `docker compose exec web node dist/reset-password.mjs` works for Docker installs.
  It uses `hashPassword` and `checkNewPassword` from `src/lib/auth.ts`, so the format and the 10-character rule can never drift from the app.
* It asks for the new password **twice on the terminal, with no echo**. There is no `--password` flag and no environment variable, on purpose (they leak
  into `ps`, shell history and CI logs). If there is no terminal it reads one line from stdin and says so.
* With one account (v1) it needs no email; with more it needs `--email`. It prints the database name and the email, and asks "type YES to change the password of
  <email> in <database>".
* In **one transaction** it sets the new hash, deletes every session of that user, and (by the existing trigger) ends the known-browser cookies. It does **not**
  touch 2FA unless asked with `--disable-2fa` (which also drops the recovery codes), and does not clear the sign-in counters unless `--clear-attempts`.
* It prints one line (`Password changed for <email>; N sessions ended.`) and exits 0, or says what is wrong and exits 1 (no such email, no database, too short).
  It never prints the password, the hash or the database URL.
* No new table or migration. About one file of 60 lines and one test that runs it against a real database; roughly an hour of work.

**Risks, and how the proposal handles each**

| Risk | Why it matters | Handling in the proposal |
|---|---|---|
| Anyone with a shell and database access can take the account over | It is the point of the command; but it also means the command is only as safe as the host | Same trust as owning the database (they could do part 1 by hand). Document it next to Docker access; no network entry point, no web route, never exposed by the app |
| Password in `ps`, shell history, logs, CI output | The classic leak of "reset password" scripts | No flag, no env var; hidden terminal prompt; never printed; a test that greps the output and the process arguments |
| Run against the wrong database (a dev `.env` vs the real one) | Changes the wrong person's login or none | Prints database name and email, and needs a typed YES |
| It could be used to bypass 2FA | `--disable-2fa` turns a reset into a 2FA removal | Off by default; prints that 2FA stays on; the flag is explicit and logged on the screen |
| Stolen sessions stay valid after a reset | The usual reason to reset is "I think somebody got in" | Always ends all sessions (part 1, step C already does) |
| It ends up in a hosted deployment where "reset" must go through email | A shell reset has no identity check | Self-host only: the file refuses to run when `SPECTRAVO_MODE` (deployment mode) is not self-host, and the hosted build does not bundle it |
| No audit trail | The owner cannot see that a reset happened | Prints one line to the terminal only (no new table); an alert on the owner's own channel (Discord/ntfy) could be added later, not now |
| A bug in the command locks everybody out | The command touches the one account | Single transaction (all or nothing); the test signs in with the new password through `checkLogin` before it passes |

**Decision for Daksh**

1. Keep parts 1 and 2 only (documented, tested, no code), **or** build the command above (about an hour, one file, one test).
2. If built: is `--disable-2fa` wanted, or should 2FA reset stay a documented SQL step only (my recommendation: keep it SQL-only; it is the rarer case and the more dangerous flag)?
3. If built: should the command also exist in the Docker image, or only for `npm run` installs?
