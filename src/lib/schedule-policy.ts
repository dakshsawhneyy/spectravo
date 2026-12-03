// The scheduling rules that BOTH the publish claim and the sweeper must agree on, in one place.
// (If they each had their own copy of "is this due?", one day they would disagree and a post
// would be claimed by nobody or published twice.) Everything is decided by the DATABASE clock
// (`now()`), never by a worker's clock: workers may be on different machines and sleep.
//
// A scheduled variant's "due time" is retry_at when a retry is waiting, otherwise scheduled_at.
//
//   due_at in the future                      -> waiting
//   due_at <= now  and  within the grace      -> publish it (a little late is fine)
//   due_at older than the grace window        -> MISSED: do not post it hours late (work/builder/m3-design.md, section 2)

export const DEFAULT_MISSED_GRACE_MINUTES = 15;

/** How late (in seconds) a scheduled post may still go out. Env MISSED_GRACE_MINUTES, default 15. */
export function missedGraceSeconds(env: Record<string, string | undefined> = process.env): number {
  const raw = env.MISSED_GRACE_MINUTES;
  const minutes = raw === undefined || raw.trim() === "" ? DEFAULT_MISSED_GRACE_MINUTES : Number(raw);
  // A typo ("fifteen", -3, 0) must not silently disable publishing: fall back to the default.
  return (Number.isFinite(minutes) && minutes >= 1 && minutes <= 24 * 60 ? minutes : DEFAULT_MISSED_GRACE_MINUTES) * 60;
}

/** SQL for "the time this variant is waiting for". `p` = table alias prefix, e.g. "v." or "". */
export const dueAtSql = (p = "") => `coalesce(${p}retry_at, ${p}scheduled_at)`;

/** SQL: due now and not older than the grace window. `graceParam` = a $n holding seconds. */
export const dueWithinGraceSql = (graceParam: string, p = "") =>
  `(${dueAtSql(p)} <= now() and ${dueAtSql(p)} >= now() - make_interval(secs => ${graceParam}::double precision))`;

/** SQL: it was due, but longer ago than the grace window. The exact complement of the above. */
export const missedSql = (graceParam: string, p = "") =>
  `(${dueAtSql(p)} < now() - make_interval(secs => ${graceParam}::double precision))`;

/** An `unknown` attempt older than this raises an alert instead of waiting silently (m2-review L-7.1). */
export const UNKNOWN_ESCALATE_AFTER_MS = 60 * 60_000;
