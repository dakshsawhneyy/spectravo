# Database migrations: the rules, and what to do when the migrate step refuses to start

Spectravo's database changes are numbered SQL files in `drizzle/`, listed in `drizzle/meta/_journal.json`. The `migrate` step
(`npm run db:migrate`, the `migrate` service in docker compose) applies the ones a database has not had yet, then starts nothing else
until it is done.

## How drizzle decides what to apply (this is the part that bites)

Each journal entry has a `when` (a timestamp in milliseconds). drizzle applies a migration only if its `when` is **later than the
`created_at` of the last migration the database recorded**. It does not look at the numbers or the names. So:

* a migration stamped **earlier** than one the database already ran is **skipped, with no error**;
* two branches that each add a migration interleave in time. Whichever merges second, a database that already ran the first branch
  skips or half-applies the second one's migration, even though a fresh database is fine and git shows no conflict.

## The rules the repository enforces

1. **Numbering has no gap and no repeat** (`0000`, `0001`, ...), and the file name starts with its own number.
2. **`when` strictly increases in journal order.** The branch that merges **second** gives its migrations a `when` later than the last
   migration already in `main` (and rebuilds its snapshots on top, see 3).
3. **The snapshots (`drizzle/meta/NNNN_snapshot.json`) form a straight line**: each one's `prevId` is the `id` of the one before. Two
   snapshots with the same parent are a collision. `drizzle-kit generate` prints "Error ... collision" for that and still **exits 0**.
4. Every journal entry has its `.sql` and its snapshot; no stray files.

`npm run check:drizzle` (CI: "schema.ts and the committed migrations agree, and the journal is in order") checks all four, and that
`drizzle-kit generate` says "No schema changes" and writes nothing. It fails on a collision. Run it before you push a branch that
touches `drizzle/`, and again after every merge of another branch that did.

`src/db/migration-upgrade.int.test.ts` proves, on a real Postgres, that a database that stopped at **each** point of the history
(for example "ran 0004 only", which is a database from the m5-engine branch) gets every later migration, and a fresh one gets all of them.

## When the migrate step says "these migrations are in the journal but this database has not recorded them"

The migrate step compares the journal with the database after it ran. This message means the database was migrated by a **different
history** than the code in front of you (typically: a database from a branch whose migrations were stamped earlier than a migration this
version adds). The stack stops on purpose: starting would leave tables missing.

Options, safest first:

1. **Restore a backup** from before the other version ran, and migrate again.
2. **Apply the missing files by hand**, oldest first, then record them. For each migration named in the message (the file is
   `drizzle/<name>.sql`; the `-->  statement-breakpoint` lines are SQL comments, psql ignores them):

   ```sh
   docker compose exec -T postgres psql -U spectravo -d spectravo -v ON_ERROR_STOP=1 -1 < drizzle/<name>.sql
   sha256sum drizzle/<name>.sql          # the hash drizzle stores
   docker compose exec postgres psql -U spectravo -d spectravo -c \
     "insert into drizzle.__drizzle_migrations (hash, created_at) values ('<the sha256 above>', <the migration's \"when\" from drizzle/meta/_journal.json>)"
   ```

   Do this on a copy first if the data matters. A migration that is already partly there (the table exists) will fail the first command:
   then it was applied under another timestamp and only the `insert` is missing. (A database that has the same migration recorded
   twice, once under its old timestamp and once under the new one, is fine: drizzle only looks at the newest row.)
