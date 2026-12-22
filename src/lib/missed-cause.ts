// M5a A3, S-165 F1: why a post is Missed. A post that was PAUSED because its login ended and then became Missed (the reconnect came more than
// the grace after its time, or it waited more than 7 days) is Missed because of the LOGIN, not because the worker was down. Missed has no
// reason column (and a migration was not needed), so the cause is recorded as ONE `failed` attempt row with this code, written in the same
// transaction as the move to Missed (connection-resume.ts `recordLoginEndedMissed`), and read back by the post page, /week and the alert.
//
// "Nothing was sent" is true of that row, like the A3 claim-side pause row (`connection_expired`): it is evidence, not a request.

/** publish_attempts.error_code of the row that says "this post was Missed because its login ended". Nothing else ever writes it. */
export const LOGIN_ENDED_MISSED_CODE = "login_ended_missed";

/**
 * SQL (a boolean expression) for a query that has `post_variants` aliased `v`: true when the NEWEST attempt of the post is that row AND it
 * belongs to the CURRENT schedule (attempt_number > attempts_at_schedule). A post the person re-scheduled ("Post it now", a new time) has
 * attempts_at_schedule moved up to the attempts so far (move-to-scheduled.ts), so if it is Missed again later for another reason (the worker
 * was down) the old login cause is not shown.
 */
export const LOGIN_ENDED_MISSED_SQL = `exists (
  select 1 from publish_attempts mx
   where mx.post_variant_id = v.id and mx.workspace_id = v.workspace_id and mx.error_code = '${LOGIN_ENDED_MISSED_CODE}'
     and mx.attempt_number > v.attempts_at_schedule
     and mx.attempt_number = (select max(attempt_number) from publish_attempts where post_variant_id = v.id))`;
