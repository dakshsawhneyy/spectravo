// "It is not there" (design 6d, test 39): the one rule that ends the freeze of an X tab whose first try ended `x_not_seen`.
//
// An `x_not_seen` attempt freezes the tab's text (the first post may still land late), and a LATER unrelated failure does not unfreeze it.
// The only exit is a person's click: they looked at x.com and it is not there. That click rewrites EVERY earlier `x_not_seen` attempt of the
// variant to `confirmed_absent_by_user` (which does not freeze), in the SAME transaction as whatever else the click does (the human-check
// screen of A5/B1 settles its own attempt there too). Without this function an X tab would stay frozen with no way out.
//
// It takes the caller's client so it joins the caller's transaction; it never opens or commits one. The screen that calls it is A5/B1 (not
// built yet): until then the only caller is the test. Scoped by workspace AND variant, so one click can never touch another post's attempts.
import type { SqlClient } from "@/lib/queue";

/** The code B1 writes when the lookups end without finding the post. Pinned equal to FROZEN_ERROR_CODES's entry by the test. */
export const NOT_SEEN_CODE = "x_not_seen";
/** The code a person's "it is not there" leaves behind. Not frozen (NOT_FROZEN_ERROR_CODES). */
export const ABSENT_BY_USER_CODE = "confirmed_absent_by_user";

/** Rewrites every `x_not_seen` attempt of this variant. Returns how many attempts were rewritten. */
export async function settleNotSeenAsAbsent(client: SqlClient, input: { workspaceId: string; variantId: string }): Promise<number> {
  const r = await client.query(
    `update publish_attempts set error_code = $3
      where workspace_id = $1 and post_variant_id = $2 and status = 'failed' and error_code = $4
      returning id`,
    [input.workspaceId, input.variantId, ABSENT_BY_USER_CODE, NOT_SEEN_CODE],
  );
  return r.rows.length;
}
