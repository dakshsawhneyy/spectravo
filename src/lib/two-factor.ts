// Optional 2FA on the Spectravo login (S-136 step 7). OFF by default: nothing changes for a self-hoster until they switch it on.
//
// States of a user's 2FA (users.totp_*):
//   off      totp_secret_enc is NULL.                                  Login asks for the password only.
//   pending  secret saved, totp_enabled_at is NULL.                    Setup was started and the first code not yet confirmed. Login ignores it.
//   on       secret saved, totp_enabled_at set.                        Login asks for a code from the app (or a recovery code) too.
//
// The secret is AES-256-GCM encrypted bound to this user's row and column (AAD "user:<id>:totp_secret", the same rule as the platform tokens
// in src/lib/connections.ts), so a ciphertext copied to another user or into another column does not decrypt. It is never logged and never in
// an error message. It is shown to its owner in plain text only while setup is pending (to type into the authenticator app), never after.
//
// A code works once: users.totp_last_step remembers the 30-second step of the last accepted code and an UPDATE ... WHERE last_step < new step
// decides the race when two sign-ins arrive with the same code. Recovery codes are used up the same way (UPDATE ... WHERE used_at IS NULL).
import { decrypt, encrypt } from "@/lib/crypto";
import { getPool } from "@/lib/db";
import {
  RECOVERY_CODE_COUNT,
  hashRecoveryCode,
  newRecoveryCode,
  newSecret,
  normalizeCode,
  normalizeRecoveryCode,
  otpauthUri,
  verifyTotp,
} from "@/lib/totp";

const ctxTotp = (userId: string) => `user:${userId}:totp_secret`;

export type Who = { userId: string; workspaceId: string; email: string };
export type TwoFactorState = "off" | "pending" | "on";

type Row = { totp_secret_enc: string | null; totp_key_version: number | null; totp_enabled_at: Date | null; totp_last_step: string | null };

async function loadRow(userId: string, workspaceId: string): Promise<Row | undefined> {
  const r = await getPool().query("select totp_secret_enc, totp_key_version, totp_enabled_at, totp_last_step from users where id = $1 and workspace_id = $2", [userId, workspaceId]);
  return r.rows[0] as Row | undefined;
}

const stateOf = (row: Row | undefined): TwoFactorState => (!row?.totp_secret_enc ? "off" : row.totp_enabled_at ? "on" : "pending");

export async function twoFactorState(userId: string, workspaceId: string): Promise<TwoFactorState> {
  return stateOf(await loadRow(userId, workspaceId));
}

function secretOf(userId: string, row: Row): string {
  return decrypt(row.totp_secret_enc!, row.totp_key_version!, ctxTotp(userId));
}

/** Starts (or restarts) setup: a NEW secret replaces a pending one. Refused while 2FA is on (turn it off first). */
export async function beginSetup(who: Who): Promise<{ ok: true; secret: string; uri: string } | { ok: false; reason: "already_on" }> {
  const secret = newSecret();
  const enc = encrypt(secret, ctxTotp(who.userId));
  // "where totp_enabled_at is null" makes the refusal atomic: a second tab cannot replace the secret of a user whose 2FA just went on.
  const r = await getPool().query(
    `update users set totp_secret_enc = $3, totp_key_version = $4, totp_last_step = null
      where id = $1 and workspace_id = $2 and totp_enabled_at is null`,
    [who.userId, who.workspaceId, enc.ciphertext, enc.keyVersion],
  );
  if (r.rowCount !== 1) return { ok: false, reason: "already_on" };
  return { ok: true, secret, uri: otpauthUri(secret, who.email) };
}

/** The secret of a setup that is not finished, for showing on the setup screen. null when there is none (off, or already on). */
export async function pendingSetup(who: Who): Promise<{ secret: string; uri: string } | null> {
  const row = await loadRow(who.userId, who.workspaceId);
  if (stateOf(row) !== "pending") return null;
  const secret = secretOf(who.userId, row!);
  return { secret, uri: otpauthUri(secret, who.email) };
}

/**
 * Confirms setup with the first code from the app and switches 2FA on. Returns the recovery codes: they are shown ONCE, only hashes are kept.
 * (The caller has already checked the password.)
 *
 * S-137 F3: turning 2FA on is the usual answer to "someone may have my password", so in the SAME transaction every OTHER session of this
 * person is ended (`keepSessionHash` = the SHA-256 of the session cookie of the browser that is doing this, null = keep none). A session
 * somebody stole before this moment must not keep working for the rest of its 30 days.
 */
export async function confirmSetup(who: Who, typedCode: string, keepSessionHash: string | null, nowSeconds = Date.now() / 1000): Promise<{ ok: true; recoveryCodes: string[] } | { ok: false; reason: "no_pending" | "bad_code" }> {
  const row = await loadRow(who.userId, who.workspaceId);
  if (stateOf(row) !== "pending") return { ok: false, reason: "no_pending" };
  const step = verifyTotp(secretOf(who.userId, row!), typedCode, nowSeconds, null);
  if (step === null) return { ok: false, reason: "bad_code" };

  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => newRecoveryCode());
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const on = await client.query(
      `update users set totp_enabled_at = now(), totp_last_step = $3
        where id = $1 and workspace_id = $2 and totp_secret_enc is not null and totp_enabled_at is null`,
      [who.userId, who.workspaceId, step],
    );
    if (on.rowCount !== 1) {
      await client.query("rollback");
      return { ok: false, reason: "no_pending" };
    }
    await client.query("delete from recovery_codes where user_id = $1 and workspace_id = $2", [who.userId, who.workspaceId]);
    for (const c of codes) {
      await client.query("insert into recovery_codes (workspace_id, user_id, code_hash) values ($1, $2, $3)", [who.workspaceId, who.userId, hashRecoveryCode(normalizeRecoveryCode(c)!)]);
    }
    await endOtherSessions(client, who, keepSessionHash);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return { ok: true, recoveryCodes: codes };
}

/** Ends every session of this person except the one with this token hash (null = none is kept). Runs inside the caller's transaction. */
async function endOtherSessions(client: { query: (sql: string, params: unknown[]) => Promise<unknown> }, who: Pick<Who, "userId" | "workspaceId">, keepSessionHash: string | null): Promise<void> {
  await client.query("delete from sessions where user_id = $1 and workspace_id = $2 and ($3::text is null or token_hash <> $3)", [who.userId, who.workspaceId, keepSessionHash]);
}

/**
 * Switches 2FA off and forgets the secret and every recovery code. (The caller has checked the password and a code.)
 * S-137 F3: like switching it on, this ends every OTHER session of this person in the same transaction (`keepSessionHash` as in confirmSetup).
 */
export async function turnOff(who: Pick<Who, "userId" | "workspaceId">, keepSessionHash: string | null): Promise<void> {
  const client = await getPool().connect();
  try {
    await client.query("begin");
    await client.query("update users set totp_secret_enc = null, totp_key_version = null, totp_enabled_at = null, totp_last_step = null where id = $1 and workspace_id = $2", [who.userId, who.workspaceId]);
    await client.query("delete from recovery_codes where user_id = $1 and workspace_id = $2", [who.userId, who.workspaceId]);
    await endOtherSessions(client, who, keepSessionHash);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Abandons a setup that was never confirmed (nothing was switched on, so nobody is signed out). Does nothing when 2FA is on. */
export async function cancelSetup(who: Pick<Who, "userId" | "workspaceId">): Promise<void> {
  await getPool().query("update users set totp_secret_enc = null, totp_key_version = null, totp_last_step = null where id = $1 and workspace_id = $2 and totp_enabled_at is null", [who.userId, who.workspaceId]);
}

export async function unusedRecoveryCodes(userId: string, workspaceId: string): Promise<number> {
  const r = await getPool().query("select count(*)::int as n from recovery_codes where user_id = $1 and workspace_id = $2 and used_at is null", [userId, workspaceId]);
  return r.rows[0].n as number;
}

/**
 * The second step of a sign-in: a 6-digit code from the app, or a recovery code. true = accepted (and now used up).
 * Nothing about WHY it failed is returned: wrong, expired, already used and malformed all look the same.
 */
export async function verifySecondFactor(userId: string, workspaceId: string, typed: string, nowSeconds = Date.now() / 1000): Promise<boolean> {
  const row = await loadRow(userId, workspaceId);
  if (stateOf(row) !== "on") return false;

  if (normalizeCode(typed)) {
    const last = row!.totp_last_step === null ? null : Number(row!.totp_last_step);
    let secret: string;
    try {
      secret = secretOf(userId, row!);
    } catch {
      // The saved secret cannot be read (the key changed, or the value was moved or damaged). Refuse, and say WHAT is wrong without any value.
      console.error("two-factor: the saved authenticator key cannot be decrypted (is ENCRYPTION_KEY the one it was set up with?)");
      return false;
    }
    const step = verifyTotp(secret, typed, nowSeconds, last);
    if (step === null) return false;
    // Two sign-ins with the same code at the same moment: only the one whose UPDATE finds an older step wins.
    const won = await getPool().query("update users set totp_last_step = $3 where id = $1 and workspace_id = $2 and (totp_last_step is null or totp_last_step < $3)", [userId, workspaceId, step]);
    return won.rowCount === 1;
  }

  const recovery = normalizeRecoveryCode(typed);
  if (!recovery) return false;
  const used = await getPool().query("update recovery_codes set used_at = now() where user_id = $1 and workspace_id = $2 and code_hash = $3 and used_at is null", [userId, workspaceId, hashRecoveryCode(recovery)]);
  return used.rowCount === 1;
}
