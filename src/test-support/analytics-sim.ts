// A small in-memory "worker tick" for the analytics planner (S-283): it wires the REAL pieces together (gates, planner, the Bluesky reader over real HTTP
// to FakeBluesky, the state function) with a clock the test controls, so a test can walk 30 days with a tick every 15 minutes in seconds.
// It models one Bluesky connection. The database version of this loop is the worker slice's job; this file is not shipped (only tests import it).
import { decisiveAccountState, gateConnection, gateFollowers, gatePosts, planPostReads, type LedgerRow, type PlanPost } from "@/lib/analytics/read-plan";
import { applyAnswer, emptyState, reserveCall, type ConnectionState } from "@/lib/analytics/read-state";
import type { ReadKind, ReadOutcome, Slot } from "@/lib/analytics/types";
import { startOfUtcDay, utcDay } from "@/lib/analytics/utc";
import { readBlueskyFollowers, readBlueskyPosts, strictPostUri } from "@/providers/atproto-metrics";

export type LoggedCall = { at: Date; kind: ReadKind; mode: "normal" | "retry" | "probe"; outcome: ReadOutcome; asked: number; returned: number; httpStatus: number | null };

export class Sim {
  state: ConnectionState = emptyState();
  posts: PlanPost[] = [];
  /** one row per platform call, oldest first (what `analytics_reads` would hold) */
  ledger: Array<LedgerRow & { httpStatus: number | null }> = [];
  calls: LoggedCall[] = [];
  /** the follower snapshot days (what `account_snapshots` would hold) */
  snapshotDays = new Set<string>();
  /** the day (UTC) and the order in which each address was asked */
  asked: Array<{ at: Date; addresses: string[]; mode: string }> = [];
  /** every time a post got a `read` row: address -> time */
  readAt = new Map<string, Date>();

  constructor(readonly did: string) {}

  uri(rkey: string): string {
    return `at://${this.did}/app.bsky.feed.post/${rkey}`;
  }

  addPost(rkey: string, publishedAt: Date, address: string | null = this.uri(rkey)): string {
    this.posts.push({ variantId: `v-${rkey}`, publishedAt, address, snapshots: [] });
    return address ?? "";
  }

  callsOf(kind: ReadKind): LoggedCall[] {
    return this.calls.filter((c) => c.kind === kind);
  }

  rowsOf(rkey: string) {
    return this.posts.find((p) => p.variantId === `v-${rkey}`)!.snapshots;
  }

  /** one tick of the loop at `now`: followers first, then posts (the profile read comes before the post read) */
  async tick(now: Date): Promise<void> {
    if (!gateConnection({ state: this.state, connection: { status: "active", updatedAt: new Date(0) }, now }).run) return;

    const fg = gateFollowers({ state: this.state.followers, now, hasSnapshotToday: this.snapshotDays.has(utcDay(now)) });
    if (fg.run) {
      const previous = [...this.ledger].reverse().find((r) => r.kind === "followers")?.requestedAt ?? null;
      // [S-284 F1] the retry of an armed follower stop is spent by the call, as for posts
      this.state = reserveCall(this.state, "followers", fg.mode);
      const r = await readBlueskyFollowers({ did: this.did, now });
      this.ledger.push({ requestedAt: now, kind: "followers", outcome: r.call.outcome, asked: 1, returned: r.call.returned, httpStatus: r.call.httpStatus });
      this.calls.push({ at: now, kind: "followers", mode: fg.mode, outcome: r.call.outcome, asked: 1, returned: r.call.returned, httpStatus: r.call.httpStatus });
      this.state = applyAnswer(this.state, { kind: "followers", outcome: r.call.outcome, now, httpStatus: r.call.httpStatus, resetAt: r.call.resetAt, previousCallAt: previous, callType: fg.mode });
      if (r.call.outcome === "ok") this.snapshotDays.add(utcDay(now));
    }

    const plan = planPostReads(this.posts, now, (a) => strictPostUri(a, this.did));
    const followersNewestFirst = [...this.ledger].reverse().filter((r) => r.kind === "followers");
    const accountSkip = decisiveAccountState(followersNewestFirst) !== null;
    const todayPostsCalls = this.ledger.filter((r) => r.kind === "posts" && r.requestedAt.getTime() >= startOfUtcDay(now).getTime());
    const gate = gatePosts({ state: this.state.posts, now, due: plan.due, todayPostsCalls, accountSkip });
    if (!gate.run) return;

    this.state = reserveCall(this.state, "posts", gate.mode);
    const addresses = gate.reads.map((d) => d.address);
    this.asked.push({ at: now, addresses, mode: gate.mode });
    const slotOf = new Map<string, Slot>(gate.reads.map((d) => [d.address, d.slot]));
    const result = await readBlueskyPosts({ did: this.did, addresses, now });
    for (const row of result.rows) {
      const post = this.posts.find((p) => p.address === row.uri)!;
      post.snapshots = [...post.snapshots, { slot: slotOf.get(row.uri)!, status: row.status, readAt: now }];
      if (row.status === "read" && !this.readAt.has(row.uri)) this.readAt.set(row.uri, now);
    }
    for (const c of result.calls) {
      this.ledger.push({ requestedAt: now, kind: "posts", outcome: c.outcome, asked: c.asked, returned: c.returned, httpStatus: c.httpStatus });
      this.calls.push({ at: now, kind: "posts", mode: gate.mode, outcome: c.outcome, asked: c.asked, returned: c.returned, httpStatus: c.httpStatus });
      if (c.countsForState) {
        this.state = applyAnswer(this.state, { kind: "posts", outcome: c.outcome, now, httpStatus: c.httpStatus, resetAt: c.resetAt, returned: c.returned, read: c.read, callType: gate.mode });
      }
    }
  }

  /** run ticks every `stepMin` minutes from `from` (inclusive) to `to` (exclusive); `before(now)` may change the world first */
  async run(from: Date, to: Date, stepMin = 15, before?: (now: Date) => void): Promise<void> {
    for (let t = from.getTime(); t < to.getTime(); t += stepMin * 60_000) {
      const now = new Date(t);
      before?.(now);
      await this.tick(now);
    }
  }
}
