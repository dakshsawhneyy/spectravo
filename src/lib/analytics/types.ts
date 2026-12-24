// The closed lists of the analytics tables (design 4.1). One list, used twice: as the TypeScript type AND as the database CHECK in
// src/db/schema.ts, so the two can never disagree. This file imports nothing (schema.ts imports it with a relative path).

/** The three reads of one post (design 5.2): 24 hours, 7 days, 28 days after it went out. */
export const ANALYTICS_SLOTS = ["d1", "d7", "d28"] as const;
export type Slot = (typeof ANALYTICS_SLOTS)[number];

/** What one read of one post gave (design 4.1 / 4.2). `unreadable` = this one post's numbers could not be read. */
export const SNAPSHOT_STATUSES = ["read", "not_returned", "unreadable"] as const;
export type SnapshotStatus = (typeof SNAPSHOT_STATUSES)[number];

export const SNAPSHOT_SOURCES = ["bluesky_getposts", "x_lookup"] as const;
export type SnapshotSource = (typeof SNAPSHOT_SOURCES)[number];

/** The two kinds of read. Failures, streaks and stops are kept per kind (design 4.1, S-254 G1). */
export const READ_KINDS = ["posts", "followers"] as const;
export type ReadKind = (typeof READ_KINDS)[number];

export const READ_MODES = ["bluesky", "x_lookup", "x_user"] as const;
export type ReadMode = (typeof READ_MODES)[number];

/**
 * The closed list of what a platform call can end in (design 4.1; R11: only these words and the status number are ever stored, never a platform's
 * own text). `reserved` is the in-flight ledger row, not an answer.
 */
export const READ_OUTCOMES = [
  "reserved",
  "ok",
  "unreachable",
  "rate_limited",
  "server_error",
  "unreadable",
  "rejected",
  "login_ended",
  "login_rejected",
  "credits_empty",
  "no_token",
  "account_not_found",
  "account_deactivated",
  "account_suspended",
] as const;
export type ReadOutcome = (typeof READ_OUTCOMES)[number];

/** Why a whole connection is not read (per connection: the token and the credit are shared by both kinds). `unreadable` is NOT here (S-254 G1). */
export const STOP_REASONS = ["login_ended", "login_rejected", "credits_empty"] as const;
export type StopReason = (typeof STOP_REASONS)[number];
