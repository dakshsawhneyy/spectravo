// The numbers that bound what an AI client can do through /api/mcp (S-270; work/builder/mcp-design.md 1.2, 2.3, 2.5, 2.8).
// CODE CONSTANTS on purpose, not environment variables (precedent: src/lib/spend-policy.ts): a typo in .env must not be able to raise a cap.
// Every number below is the design's proposal; Daksh may change any of them (design section 10, question 4).

/** Calls per rolling 60 seconds, per token: the read-only calls (the protocol handshake included) and the write tools are counted apart. */
export const MCP_READ_PER_MINUTE = 60;
export const MCP_WRITE_PER_MINUTE = 10;
/** New drafts per token per rolling 24 hours (counted from the call log, not from the posts, so create + discard cannot reset it). */
export const MCP_DRAFTS_PER_DAY = 100;
export const MCP_ITEMS_PER_CALL = 20;
export const MCP_LIST_ROWS_MAX = 50;
/** One text (the main text, or one per-platform text), in UTF-16 units (`.length`). 3,000 is the largest limit of any v1 platform (LinkedIn). */
export const MCP_TEXT_MAX = 3000;
/** A text that goes to the X rules: those rules cost grows with the square of the length (design 2.5), so they get a lower bound. */
export const MCP_X_TEXT_MAX = 1000;
/** All texts of one call together. */
export const MCP_CALL_TEXT_MAX = 30000;
/** One request body. A bigger Content-Length is refused before anything is read; a streamed body is cut here. */
export const MCP_BODY_MAX_BYTES = 256 * 1024;
/** Time the platform rules may use for one call, checked between items (used by the draft tools, a later slice). */
export const MCP_RULES_BUDGET_MS = 500;
/** AI tokens a person may have live at once. */
export const MCP_MAX_LIVE_TOKENS = 5;
/** Write calls of ONE token that may run at the same moment inside this process; the third is refused as busy before any work is done. */
export const MCP_WRITE_IN_FLIGHT_MAX = 2;
/** Call-log rows older than this are deleted by the next call of the same workspace. */
export const MCP_AUDIT_KEEP_DAYS = 90;
/** Call-log rows deleted per call at most (so one call never does unbounded cleanup work). */
export const MCP_AUDIT_PRUNE_BATCH = 500;

/**
 * The tools that write. They have their own, lower per-minute cap and the busy check. Today (M1) no tool of this name exists, so a call that names one
 * is answered by the protocol layer as an unknown tool; it is counted as a write call all the same, so the day the tool exists its cap already works.
 */
export const MCP_WRITE_TOOLS: readonly string[] = ["create_drafts", "update_draft", "discard_draft"];
export const isWriteTool = (tool: string): boolean => MCP_WRITE_TOOLS.includes(tool);

// ---- size rules for tool input (pure; the draft tools of a later slice call this before any platform rule runs) ------------------------------------

export type SizedItem = { texts: string[]; xText: string | null };
/**
 * A plain sentence naming the limit that is broken, or null. `xText` is the text that goes to the X rules (only when the item INCLUDES X), the others
 * are every text of the item. Checked with `.length` first, a cheap upper bound of what the rules count.
 */
export function sizeProblem(items: SizedItem[]): string | null {
  if (items.length > MCP_ITEMS_PER_CALL) return `Too many items in one call: the limit is ${MCP_ITEMS_PER_CALL} (MCP_ITEMS_PER_CALL). Send fewer.`;
  let total = 0;
  for (const it of items) {
    for (const t of it.texts) {
      if (t.length > MCP_TEXT_MAX) return `A text is too long: the limit is ${MCP_TEXT_MAX} characters (MCP_TEXT_MAX).`;
      total += t.length;
    }
    if (it.xText !== null && it.xText.length > MCP_X_TEXT_MAX) return `The text for X is too long to check: the limit is ${MCP_X_TEXT_MAX} characters (MCP_X_TEXT_MAX). Send a shorter text for X.`;
  }
  if (total > MCP_CALL_TEXT_MAX) return `Too much text in one call: the limit is ${MCP_CALL_TEXT_MAX} characters over all texts (MCP_CALL_TEXT_MAX). Send fewer items.`;
  return null;
}

// ---- the busy check: write calls of one token running right now in this process ------------------------------------------------------------------

const inFlight = new Map<string, number>();
/**
 * Called with no await between the check and the increment, so two calls cannot both pass at 1. Returns a `leave` function (call it in a `finally`) or
 * null when the token already has MCP_WRITE_IN_FLIGHT_MAX write calls running. `leave` is safe to call twice.
 */
export function enterWrite(tokenId: string): (() => void) | null {
  const n = inFlight.get(tokenId) ?? 0;
  if (n >= MCP_WRITE_IN_FLIGHT_MAX) return null;
  inFlight.set(tokenId, n + 1);
  let left = false;
  return () => {
    if (left) return;
    left = true;
    const m = (inFlight.get(tokenId) ?? 1) - 1;
    if (m <= 0) inFlight.delete(tokenId);
    else inFlight.set(tokenId, m);
  };
}
/** For tests only: how many write calls of this token are running. */
export const writesInFlight = (tokenId: string): number => inFlight.get(tokenId) ?? 0;

// ---- the counts (each takes anything with `query`, so a call's own transaction client or the pool both work) -------------------------------------

export type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

/** What a cap refusal says and when to come back. Plain words; never a header or body value from the request. */
export type CapRefusal = { code: "cap_minute_read" | "cap_minute_write" | "cap_day_drafts"; message: string; retryAfterSeconds: number };

/**
 * Calls of this token in the last 60 seconds of the same kind (write tools, or everything else). Returns a refusal when the call that is about to
 * be accepted would pass the cap. `retryAfterSeconds` is when the OLDEST counted row leaves the window (at least 1).
 */
export async function minuteCapRefusal(db: Queryable, tokenId: string, write: boolean): Promise<CapRefusal | null> {
  const cap = write ? MCP_WRITE_PER_MINUTE : MCP_READ_PER_MINUTE;
  const r = await db.query(
    `select count(*)::int as n, coalesce(ceil(60 - extract(epoch from (now() - min(at)))), 1)::int as wait
       from mcp_calls where token_id = $1 and at > now() - interval '60 seconds' and (tool = any($2::text[])) = $3`,
    [tokenId, [...MCP_WRITE_TOOLS], write],
  );
  const n = Number(r.rows[0].n);
  if (n < cap) return null;
  const wait = Math.max(1, Number(r.rows[0].wait));
  return {
    code: write ? "cap_minute_write" : "cap_minute_read",
    message: `This token has used its ${cap} ${write ? "write calls" : "calls"} for this minute. Try again in ${wait} second${wait === 1 ? "" : "s"}.`,
    retryAfterSeconds: wait,
  };
}

/** Drafts created by this token in the last 24 hours (from the call log), and a refusal when `wanted` more would pass the cap (the whole call is refused). */
export async function dayCapRefusal(db: Queryable, tokenId: string, wanted: number): Promise<CapRefusal | null> {
  const r = await db.query(
    `select coalesce(sum(n_created), 0)::int as made, coalesce(ceil(extract(epoch from (min(at) + interval '24 hours' - now()))), 1)::int as wait
       from mcp_calls where token_id = $1 and at > now() - interval '24 hours' and n_created > 0`,
    [tokenId],
  );
  const made = Number(r.rows[0].made);
  if (made + wanted <= MCP_DRAFTS_PER_DAY) return null;
  const left = Math.max(0, MCP_DRAFTS_PER_DAY - made);
  const wait = Math.max(1, Number(r.rows[0].wait));
  return {
    code: "cap_day_drafts",
    message: `This token may make ${MCP_DRAFTS_PER_DAY} drafts per 24 hours and has ${left} left; this call would make ${wanted}. Nothing was saved. Send fewer, or try again in about ${Math.ceil(wait / 60)} minute${Math.ceil(wait / 60) === 1 ? "" : "s"}.`,
    retryAfterSeconds: wait,
  };
}
