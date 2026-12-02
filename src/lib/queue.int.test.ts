import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { createBoss, sendInTransaction } from "./queue";

// Integration test against a REAL Postgres. Skipped unless TEST_DATABASE_URL is set
// (CI sets it; the database must already be migrated).
//   TEST_DATABASE_URL=postgres://... npm test
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("sendInTransaction (pg-boss send inside our transaction)", () => {
  const queue = `txn-test-${crypto.randomUUID()}`;
  let pool: pg.Pool;
  let boss: ReturnType<typeof createBoss>;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    pool = new pg.Pool({ connectionString: url, max: 2 });
    boss = createBoss("migrate"); // role "migrate" may create pg-boss tables if missing
    await boss.start();
    await boss.createQueue(queue);
  });

  afterAll(async () => {
    await boss?.deleteQueue(queue);
    await boss?.stop({ graceful: true });
    await pool?.end();
  });

  const jobCount = async () =>
    Number(
      (await pool.query("select count(*)::int as n from pgboss.job where name = $1", [queue]))
        .rows[0].n,
    );

  it("a rolled-back transaction leaves NO job behind", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const id = await sendInTransaction(boss, client, queue, { n: 1 });
      expect(id).toBeTruthy();
      await client.query("rollback");
    } finally {
      client.release();
    }
    expect(await jobCount()).toBe(0);
  });

  it("a committed transaction leaves exactly one job", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await sendInTransaction(boss, client, queue, { n: 2 });
      await client.query("commit");
    } finally {
      client.release();
    }
    expect(await jobCount()).toBe(1);
  });
});
