import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import type { Credentials } from "@/providers/types";

// Integration test against a REAL Postgres (TEST_DATABASE_URL, already migrated).
// Skipped when TEST_DATABASE_URL is not set (CI sets it).
//
// M-2 (review): two simultaneous "Connect" clicks used to leave a connection whose tokens
// could never be decrypted (19 of 20 runs). Tokens are encrypted bound to the row id, so
// if the two calls picked different ids the loser's ciphertext landed in the winner's row.
const url = process.env.TEST_DATABASE_URL;
const RUNS = 30; // the review reproduced the bug with 20

describe.skipIf(!url)("saveConnection under concurrency (real Postgres)", () => {
  let pool: import("pg").Pool;
  let conns: typeof import("@/lib/connections");
  let workspaceId: string;
  let userId: string;

  const creds = (accountId: string, tag: string): Credentials => ({
    accessToken: `access-${tag}-${randomBytes(8).toString("hex")}`,
    refreshToken: `refresh-${tag}-${randomBytes(8).toString("hex")}`,
    accountId,
    accountLabel: `label-${tag}.test`,
  });
  const rowsFor = async (accountId: string) =>
    (await pool.query("select * from connections where workspace_id = $1 and external_account_id = $2", [workspaceId, accountId])).rows;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.ENCRYPTION_KEY ||= randomBytes(32).toString("base64");
    process.env.ENCRYPTION_KEY_VERSION ||= "1";
    pool = (await import("@/lib/db")).getPool();
    conns = await import("@/lib/connections");
    workspaceId = (await pool.query("insert into workspaces (name) values ('m2 connect race') returning id")).rows[0].id;
    userId = (
      await pool.query("insert into users (workspace_id, email) values ($1, $2) returning id", [workspaceId, `race-${randomUUID()}@example.test`])
    ).rows[0].id;
  }, 60_000);

  afterAll(async () => {
    await pool?.query("delete from workspaces where id = $1", [workspaceId]);
    await pool?.end();
  }, 60_000);

  it(`${RUNS} runs of a double Connect on a NEW account: one row, same id, always decryptable`, async () => {
    let decryptable = 0;
    for (let i = 0; i < RUNS; i++) {
      const accountId = `did:plc:race${i}-${randomUUID()}`;
      const a = creds(accountId, "A");
      const b = creds(accountId, "B");
      const [idA, idB] = await Promise.all([
        conns.saveConnection({ workspaceId, userId, platform: "bluesky", credentials: a }),
        conns.saveConnection({ workspaceId, userId, platform: "bluesky", credentials: b }),
      ]);
      const rows = await rowsFor(accountId);
      expect(rows).toHaveLength(1);
      expect(idA).toBe(rows[0].id);
      expect(idB).toBe(rows[0].id);
      // THE check: the saved tokens decrypt, and they are exactly one of the two attempts'.
      const got = conns.credentialsFromRow(rows[0]);
      const winner = got.accessToken === a.accessToken ? a : b;
      expect(got.accessToken).toBe(winner.accessToken);
      expect(got.refreshToken).toBe(winner.refreshToken); // access and refresh from the SAME attempt
      decryptable++;
    }
    expect(decryptable).toBe(RUNS);
  }, 120_000);

  it(`${RUNS} runs of a double Connect on an EXISTING account (reconnect): same id kept, always decryptable`, async () => {
    for (let i = 0; i < RUNS; i++) {
      const accountId = `did:plc:reconn${i}-${randomUUID()}`;
      const firstId = await conns.saveConnection({ workspaceId, userId, platform: "bluesky", credentials: creds(accountId, "first") });
      const a = creds(accountId, "A");
      const b = creds(accountId, "B");
      const ids = await Promise.all([
        conns.saveConnection({ workspaceId, userId, platform: "bluesky", credentials: a }),
        conns.saveConnection({ workspaceId, userId, platform: "bluesky", credentials: b }),
      ]);
      expect(ids).toEqual([firstId, firstId]);
      const rows = await rowsFor(accountId);
      expect(rows).toHaveLength(1);
      const got = conns.credentialsFromRow(rows[0]);
      expect([a.accessToken, b.accessToken]).toContain(got.accessToken);
      expect(got.refreshToken).toBe(got.accessToken === a.accessToken ? a.refreshToken : b.refreshToken);
    }
  }, 120_000);

  it("five at once on a new account still leaves one decryptable row", async () => {
    const accountId = `did:plc:five-${randomUUID()}`;
    const ids = await Promise.all(
      Array.from({ length: 5 }, (_, i) => conns.saveConnection({ workspaceId, userId, platform: "bluesky", credentials: creds(accountId, `n${i}`) })),
    );
    expect(new Set(ids).size).toBe(1);
    const rows = await rowsFor(accountId);
    expect(rows).toHaveLength(1);
    expect(() => conns.credentialsFromRow(rows[0])).not.toThrow();
  }, 60_000);

  it("different accounts connecting at the same time do not block or corrupt each other", async () => {
    const accounts = Array.from({ length: 6 }, (_, i) => `did:plc:multi${i}-${randomUUID()}`);
    const inputs = accounts.map((a) => creds(a, "m"));
    await Promise.all(inputs.map((c) => conns.saveConnection({ workspaceId, userId, platform: "bluesky", credentials: c })));
    for (const c of inputs) {
      const rows = await rowsFor(c.accountId);
      expect(rows).toHaveLength(1);
      expect(conns.credentialsFromRow(rows[0]).accessToken).toBe(c.accessToken);
    }
  }, 60_000);

  it("a failure inside the transaction saves nothing (no half-written row)", async () => {
    const accountId = `did:plc:bad-${randomUUID()}`;
    // user id that does not exist -> the insert violates a foreign key
    await expect(
      conns.saveConnection({ workspaceId, userId: randomUUID(), platform: "bluesky", credentials: creds(accountId, "x") }),
    ).rejects.toThrow();
    expect(await rowsFor(accountId)).toHaveLength(0);
    // and the pool is still healthy afterwards (the client was released)
    await conns.saveConnection({ workspaceId, userId, platform: "bluesky", credentials: creds(accountId, "ok") });
    expect(await rowsFor(accountId)).toHaveLength(1);
  }, 60_000);
});
