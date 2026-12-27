// What state a card is in (S-299 R6, design 6.1 to 6.3): ONE state per card, the worst of the connection's stops and the latest answer of each kind, in the order
// of 6.3. Pure: no clock of its own, no database. The words are in lines.ts; this file only decides WHICH sentence a card gets and what time it names.
import { READER_VERSION } from "./config";
import { stopHolds, type ConnectionState } from "./read-state";
import type { UnreadableNext } from "./lines";
import { READ_OUTCOMES, type ReadKind, type ReadOutcome } from "./types";

/** One state line per card, worst first (design 6.3). `unreadable` and `rejected` rank ABOVE `cap_month` on purpose: a cap reached because of repeated unreadable answers must not hide the cause (F4). */
export const STATE_ORDER = [
  "login_ended",
  "login_rejected",
  "credits_empty",
  "unreadable",
  "rejected",
  "account_suspended",
  "account_deactivated",
  "account_not_found",
  "cap_month",
  "rate_limited",
  "server_error",
  "unreachable",
  "no_token",
  "late",
  "no_first_read",
  "ok",
] as const;
export type StateWord = (typeof STATE_ORDER)[number];

/**
 * Every outcome of the closed list (types.ts) maps to a state word or to "none" (an answer that is not a state: `ok` is the good case, `reserved` is the
 * in-flight ledger row, never a state). A new outcome without a row here fails to compile, and a test walks the list (design test 6).
 */
export const OUTCOME_STATE: Record<ReadOutcome, StateWord | "none"> = {
  reserved: "none",
  ok: "ok",
  unreachable: "unreachable",
  rate_limited: "rate_limited",
  server_error: "server_error",
  unreadable: "unreadable",
  rejected: "rejected",
  login_ended: "login_ended",
  login_rejected: "login_rejected",
  credits_empty: "credits_empty",
  no_token: "no_token",
  account_not_found: "account_not_found",
  account_deactivated: "account_deactivated",
  account_suspended: "account_suspended",
};

/** `late`: the last good read is older than 26 hours on an active connection (a daily follower read plus 2 hours, 6.2). */
export const LATE_AFTER_MS = 26 * 3_600_000;

export type CardStateInput = {
  platform: "bluesky" | "x";
  /** `connections.status` */
  connectionStatus: string;
  /** the analytics_state row, or null when the worker has not looked at this connection yet */
  state: ConnectionState | null;
  /** the latest DECISIVE profile answer (ok or one of the three account states), from the ledger, or null */
  decisive: ReadOutcome | null;
  /** the status number of the newest `rejected` call, to say it on the card */
  rejectedStatus: number | null;
  now: Date;
  /** does the card have a number at all (a follower snapshot or a read post)? `no_first_read` is only for a card with none */
  hasAnyNumber: boolean;
  /** when the connection stopped being active (its row's last change), to say "ended on 18 Dec" */
  statusChangedAt?: Date | null;
  /** a monthly cap that is reached (X only; Bluesky has none) */
  capReached: boolean;
  /** this version has no reader for the platform at all (X until Part 2) */
  notRead: boolean;
};

export type CardState = {
  word: StateWord | "not_read";
  /** which kinds the line is about (the `unreadable` line names the kind; "the other kind is still read") */
  kinds: ReadKind[];
  /** the time the line names ("will try again at ..."), when there is one and it is still ahead */
  nextTry: Date | null;
  httpStatus: number | null;
  /** the last good read, for `late` */
  lastOkAt: Date | null;
  /** for `login_ended`: the day the login ended */
  endedAt?: Date | null;
};

const rank = (w: StateWord) => STATE_ORDER.indexOf(w);

export function cardState(i: CardStateInput): CardState {
  if (i.notRead) return { word: "not_read", kinds: [], nextTry: null, httpStatus: null, lastOkAt: null };
  const st = i.state;
  const found: Array<{ word: StateWord; kind?: ReadKind; nextTry?: Date | null }> = [];
  const future = (d: Date | null | undefined) => (d && d.getTime() > i.now.getTime() ? d : null);

  if (i.connectionStatus !== "active") found.push({ word: "login_ended" });
  if (st?.stopReason === "login_rejected") found.push({ word: "login_rejected" });
  if (st?.stopReason === "credits_empty") found.push({ word: "credits_empty", nextTry: future(st.stopRetryAt) });
  if (i.capReached) found.push({ word: "cap_month" });

  if (st) {
    for (const kind of ["posts", "followers"] as const) {
      const ks = st[kind];
      const o = ks.lastOutcome;
      if (ks.unreadableVersion === READER_VERSION && stopHolds(ks)) found.push({ word: "unreadable", kind });
      else if (o && OUTCOME_STATE[o] !== "none" && OUTCOME_STATE[o] !== "ok") {
        const word = OUTCOME_STATE[o] as StateWord;
        // the three account answers come from the latest DECISIVE profile read below (a later failed read must not hide them)
        if (word === "account_not_found" || word === "account_deactivated" || word === "account_suspended") continue;
        // `login_ended`, `login_rejected`, `credits_empty` are written by the connection rows above, not by a kind's last answer
        if (word === "login_ended" || word === "login_rejected" || word === "credits_empty") continue;
        found.push({ word, kind, nextTry: future(ks.nextTryAt) });
      }
    }
    if (i.decisive === "account_not_found" || i.decisive === "account_deactivated" || i.decisive === "account_suspended") {
      found.push({ word: i.decisive, kind: "followers", nextTry: future(st.followers.nextTryAt) });
    }
  }

  if (found.length === 0) {
    if (!i.hasAnyNumber && !st?.lastOkAt) return { word: "no_first_read", kinds: [], nextTry: null, httpStatus: null, lastOkAt: null };
    if (st?.lastOkAt && i.now.getTime() - st.lastOkAt.getTime() > LATE_AFTER_MS) {
      return { word: "late", kinds: [], nextTry: future(st.posts.nextTryAt) ?? future(st.followers.nextTryAt), httpStatus: null, lastOkAt: st.lastOkAt };
    }
    return { word: "ok", kinds: [], nextTry: null, httpStatus: null, lastOkAt: st?.lastOkAt ?? null };
  }
  found.sort((a, b) => rank(a.word) - rank(b.word));
  const worst = found[0];
  const endedAt = worst.word === "login_ended" ? (i.statusChangedAt ?? null) : null;
  const kinds = [...new Set(found.filter((f) => f.word === worst.word && f.kind).map((f) => f.kind!))];
  return {
    word: worst.word,
    kinds,
    nextTry: worst.nextTry ?? found.find((f) => f.word === worst.word && f.nextTry)?.nextTry ?? null,
    httpStatus: worst.word === "rejected" ? i.rejectedStatus : null,
    lastOkAt: st?.lastOkAt ?? null,
    endedAt,
  };
}

/** Test 6 helper: the outcomes the table above treats as a state (everything but `ok` and `reserved`). */
export const OUTCOMES_THAT_ARE_STATES = READ_OUTCOMES.filter((o) => OUTCOME_STATE[o] !== "none" && OUTCOME_STATE[o] !== "ok");

/**
 * [S-305 L1, S-309 L1] What the note (and the state line) for unreadable posts may promise, read from ONE kind's own stop (design 5.3a) and `now`; nothing else.
 * No stop of THIS reader version armed: `rule` (the per-post rule of design 4.2). Armed, the retry still set: `retry` while its time (`unreadableRetryAt`) is in the
 * future, `retry_due` once it has passed (the retry then waits for a post that is due: gatePosts returns `nothing_due` first; for followers it runs at the next round).
 * Armed, the retry spent: `probe`. `kind` is "posts" for the note under the post numbers; the state line also asks for "followers".
 */
export function unreadableNextOf(state: ConnectionState | null, now: Date, kind: "posts" | "followers" = "posts"): UnreadableNext {
  const ks = state?.[kind];
  if (!ks || !stopHolds(ks)) return { kind: "rule" };
  const at = ks.unreadableRetryAt;
  if (!at) return { kind: "probe" };
  return at.getTime() > now.getTime() ? { kind: "retry", at } : { kind: "retry_due" };
}
