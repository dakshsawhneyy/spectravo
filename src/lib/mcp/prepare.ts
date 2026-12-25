// Turning what an AI client sent into what may be saved, BEFORE any transaction and any lock (S-297 A4; work/builder/mcp-design.md 1.2, 2.3 step 4, 2.5).
//
// Everything here is pure CPU (plus two small reads of the database that take no lock): the size limits, the platform rules (`checkText`, `xCost`), the
// time budget, the reading of the suggested time. The platform rules are the only slow thing the AI can make us run (the X counter's cost grows with the
// square of the text, design 2.5), so they run:
//   * only for the INCLUDED tabs among bluesky, x and linkedin: never for an excluded tab, never for threads (design 1.2, rev3 N7);
//   * for X only on a text of at most MCP_X_TEXT_MAX units (limits.ts sizeProblem, checked first);
//   * under a time budget (MCP_RULES_BUDGET_MS) checked between items: when it is used up, the remaining items are refused as "too heavy" and nothing is saved for them;
//   * after the cap pre-check (handler.ts), so a call that is going to be refused for its caps costs no rule time;
//   * with NO lock held (runCall has not started yet): a slow text never makes another call of the same token wait.
// Nothing here writes, schedules or calls a provider.
import type { Pool } from "pg";
import { normaliseDraftInput, readSnapshot, type DraftSnapshot, type Normalised } from "@/lib/drafts";
import { MCP_RULES_BUDGET_MS, sizeProblem, type SizedItem } from "@/lib/mcp/limits";
import { createDraftsInput, updateDraftInput, type CreateItemArgs, type UpdateDraftArgs } from "@/lib/mcp/schemas";
import type { TabCard } from "@/lib/mcp/card";
import type { VerifiedToken } from "@/lib/mcp/tokens";
import { isValidTimeZone as intlKnowsZone, resolveLocalTime } from "@/lib/schedule-time";
import { PLATFORM_IDS, PLATFORM_RULES, checkText, xCost, xCostLines, type PlatformId } from "@/platforms/rules";

/** The three platforms an AI may write for. */
export const V1_PLATFORMS: readonly PlatformId[] = ["bluesky", "x", "linkedin"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Control characters, line breaks and direction/format characters: a note or a client name is shown on screen as ONE line of plain text. */
const BAD_LINE_CHARS = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
const PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000000";

export const THREADS_REFUSAL = "Threads is not in Spectravo yet. Name only bluesky, x or linkedin.";
export const TOO_HEAVY = `This call is too heavy for one request (checking the texts has a time limit of ${MCP_RULES_BUDGET_MS} ms), so this item was not checked or saved. Send fewer items per call.`;

export type Clock = () => number;
const realClock: Clock = () => performance.now();

// ---- small readers --------------------------------------------------------------------------------------------------------------------------------

/** Intl accepts abbreviations such as IST or EST: an IANA name (`Area/Place`, or UTC) is the only form Spectravo takes. */
const isValidTimeZone = (z: string): boolean => (z === "UTC" || /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)+$/.test(z)) && intlKnowsZone(z);

/** The one-line note, or null when there is none; `undefined` = not mentioned (an update keeps the old one); an error sentence when it is not acceptable. An empty string clears. */
export function readNote(raw: string | undefined): { ok: true; note: string | null | undefined } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true, note: undefined };
  const t = raw.trim();
  if (t === "") return { ok: true, note: null };
  if ([...t].length > 280) return { ok: false, message: "The note is longer than 280 characters." };
  if (BAD_LINE_CHARS.test(t)) return { ok: false, message: "The note must be one line of plain text (no line breaks or control characters)." };
  return { ok: true, note: t };
}

export type Suggested = { at: Date | null; timezone: string | null };
/** The suggested time: an ISO 8601 instant WITH an offset (`Z` or `+05:30`), or a local `YYYY-MM-DDTHH:mm` together with an IANA zone. Never relative to now: it is only a note. */
export function readSuggestedTime(at: string | undefined, zone: string | undefined): { ok: true; value: Suggested | undefined } | { ok: false; message: string } {
  if (at === undefined) return zone === undefined ? { ok: true, value: undefined } : { ok: false, message: "suggested_timezone needs suggested_at." };
  const a = at.trim();
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(a)) {
    const d = new Date(a.replace(" ", "T"));
    if (Number.isNaN(d.getTime())) return { ok: false, message: "suggested_at is not a real date and time." };
    if (zone !== undefined && !isValidTimeZone(zone)) return { ok: false, message: "suggested_timezone is not a time zone name Spectravo knows. Use a name like Asia/Kolkata." };
    return { ok: true, value: { at: d, timezone: zone ?? null } };
  }
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/.test(a)) {
    if (zone === undefined) return { ok: false, message: "suggested_at has no offset: add one (2026-12-25T09:00:00+05:30) or send suggested_timezone (Asia/Kolkata)." };
    if (!isValidTimeZone(zone)) return { ok: false, message: "suggested_timezone is not a time zone name Spectravo knows. Use a name like Asia/Kolkata." };
    const r = resolveLocalTime(a.replace(" ", "T"), zone);
    if (!r.ok) return { ok: false, message: `suggested_at: ${r.message}` };
    return { ok: true, value: { at: r.utc, timezone: r.timeZone } };
  }
  return { ok: false, message: "suggested_at must be an ISO 8601 time with an offset (2026-12-25T09:00:00+05:30) or a local time (2026-12-25T09:00) with suggested_timezone." };
}

/** The label the client gave itself, only when the request carries it (the 2026-07-28 revision puts it in `_meta` on every request); one plain line of at most 80 characters, else null. */
export function clientNameOf(params: unknown): string | null {
  const meta = params && typeof params === "object" ? (params as { _meta?: unknown })._meta : undefined;
  const info = meta && typeof meta === "object" ? (meta as Record<string, unknown>)["io.modelcontextprotocol/clientInfo"] : undefined;
  const name = info && typeof info === "object" ? (info as { name?: unknown }).name : undefined;
  if (typeof name !== "string") return null;
  const t = name.trim();
  if (t === "" || [...t].length > 80 || BAD_LINE_CHARS.test(t)) return null;
  return t;
}

// ---- which platforms an item goes to ---------------------------------------------------------------------------------------------------------------

/**
 * The platforms an item INCLUDES (design 1.2): the ones named in `platforms`; or, when `platforms` is left out, every connected v1 platform (and, when
 * nothing is connected yet, all three, as copy-only tabs: the composer does the same). `per_platform` may only name an included platform.
 */
export function includedFor(item: { platforms?: readonly string[]; per_platform?: Partial<Record<string, string>> }, connected: ReadonlySet<PlatformId>): { ok: true; included: PlatformId[] } | { ok: false; message: string } {
  const named = item.platforms;
  if (named?.includes("threads") || item.per_platform?.threads !== undefined) return { ok: false, message: THREADS_REFUSAL };
  let set: PlatformId[];
  if (named !== undefined) set = V1_PLATFORMS.filter((p) => named.includes(p));
  else set = V1_PLATFORMS.filter((p) => connected.has(p));
  if (named === undefined && set.length === 0) set = [...V1_PLATFORMS];
  if (set.length === 0) return { ok: false, message: "platforms is empty: name at least one of bluesky, x or linkedin." };
  for (const p of V1_PLATFORMS) {
    if (item.per_platform?.[p] !== undefined && !set.includes(p)) {
      return { ok: false, message: `per_platform names ${p}, which is not in this item's platforms${named === undefined ? " (no connected account for it: add it to platforms to make a copy-only tab)" : ""}.` };
    }
  }
  return { ok: true, included: set };
}

// ---- the platform rules for the tabs of one item -----------------------------------------------------------------------------------------------------

type RuleOutcome = { cardTabs: TabCard[]; message: string | null };

/**
 * Runs the rules for the included v1 tabs and shapes the card's tabs. The only place that calls `checkText` / `xCost` for the AI path. `bodies` is the stored
 * text of every tab (already normalised). An error-severity problem makes `message` a sentence that names the platform and its limit.
 */
function runRules(bodies: Record<PlatformId, string>, included: readonly PlatformId[], connected: ReadonlySet<PlatformId>): RuleOutcome {
  const cardTabs: TabCard[] = [];
  const failures: string[] = [];
  for (const p of PLATFORM_IDS) {
    const on = included.includes(p) && V1_PLATFORMS.includes(p);
    if (!on) {
      cardTabs.push({ platform: p, included: false, connected: connected.has(p) });
      continue;
    }
    const r = checkText(p, bodies[p]);
    const tab: TabCard = { platform: p, included: true, connected: connected.has(p), used: r.used, limit: r.limit, ok: r.ok, problems: r.problems };
    if (p === "x") tab.estimated_cost = xCostLines(xCost(bodies[p])).short;
    cardTabs.push(tab);
    const errors = r.problems.filter((x) => x.severity === "error");
    if (errors.length) failures.push(`${PLATFORM_RULES[p].label} (${r.used} of ${r.limit}): ${errors.map((e) => e.message).join(" ")}`);
  }
  return { cardTabs, message: failures.length ? `${failures.join(" ")} Nothing was saved for this item. Shorten the text for that platform and send it again.` : null };
}

// ---- create_drafts -----------------------------------------------------------------------------------------------------------------------------------

export type PreparedCreateItem =
  | { ok: false; index: number; message: string }
  | {
      ok: true;
      index: number;
      requestId: string | null;
      normalised: Normalised;
      included: PlatformId[];
      cardTabs: TabCard[];
      suggestedAt: Date | null;
      suggestedTimezone: string | null;
      note: string | null;
      clientName: string | null;
    };
export type PreparedCreate = { kind: "create"; items: PreparedCreateItem[] };

function sizedOf(item: CreateItemArgs, included: readonly PlatformId[] | null): SizedItem {
  const texts = [item.text, ...Object.values(item.per_platform ?? {}).filter((v): v is string => typeof v === "string")];
  const xIncluded = included !== null && included.includes("x");
  return { texts, xText: xIncluded ? (item.per_platform?.x ?? item.text) : null };
}

/** The whole call: size limits first (refuses the call, no rule runs), then each item in order under the time budget. */
export function prepareCreate(items: readonly CreateItemArgs[], connected: ReadonlySet<PlatformId>, clientName: string | null, now: Clock = realClock): { kind: "refuse"; message: string } | PreparedCreate {
  const resolved = items.map((it) => includedFor(it, connected));
  const size = sizeProblem(items.map((it, i) => sizedOf(it, resolved[i].ok ? resolved[i].included : null)));
  if (size) return { kind: "refuse", message: size };
  const deadline = now() + MCP_RULES_BUDGET_MS;
  const out: PreparedCreateItem[] = items.map((it, index): PreparedCreateItem => {
    const inc = resolved[index];
    if (!inc.ok) return { ok: false, index, message: inc.message };
    if (now() >= deadline) return { ok: false, index, message: TOO_HEAVY };
    if (it.text.trim() === "") return { ok: false, index, message: "text is empty. Write the post first." };
    if (it.request_id !== undefined && !UUID.test(it.request_id)) return { ok: false, index, message: "request_id must be a UUID (for example 123e4567-e89b-42d3-a456-426614174000)." };
    const note = readNote(it.note);
    if (!note.ok) return { ok: false, index, message: note.message };
    const when = readSuggestedTime(it.suggested_at, it.suggested_timezone);
    if (!when.ok) return { ok: false, index, message: when.message };
    const tabs = PLATFORM_IDS.map((platform) => {
      const included = inc.included.includes(platform);
      const own = included ? it.per_platform?.[platform] : undefined;
      return own === undefined ? { platform, linked: true, included, body: undefined as string | undefined } : { platform, linked: false, included, body: own };
    });
    // The stored shape is decided by the composer's own validator (NUL, newlines, the 20,000 cap): the same function, so the same answers.
    const v = normaliseDraftInput({ workspaceId: "", userId: "", clientRequestId: PLACEHOLDER_ID, baseRevision: null, main: it.text, tabs });
    if (!v.ok) return { ok: false, index, message: v.message };
    const bodies = Object.fromEntries(v.value.tabs.map((t) => [t.platform, t.body])) as Record<PlatformId, string>;
    const ruled = runRules(bodies, inc.included, connected);
    if (ruled.message) return { ok: false, index, message: ruled.message };
    return {
      ok: true,
      index,
      requestId: it.request_id?.toLowerCase() ?? null,
      normalised: v.value,
      included: inc.included,
      cardTabs: ruled.cardTabs,
      suggestedAt: when.value?.at ?? null,
      suggestedTimezone: when.value?.timezone ?? null,
      note: note.note ?? null,
      clientName,
    };
  });
  return { kind: "create", items: out };
}

// ---- update_draft ------------------------------------------------------------------------------------------------------------------------------------

export type PreparedUpdate =
  | { kind: "update"; skip: true; postId: string }
  | {
      kind: "update";
      skip: false;
      postId: string;
      baseRevision: number;
      normalised: Normalised;
      included: PlatformId[];
      cardTabs: TabCard[];
      /** undefined = keep what is stored; null = clear. */
      note: string | null | undefined;
      suggested: Suggested | undefined;
      clientName: string | null;
      /** A sentence when the new text breaks a platform's rules: nothing is written. */
      problem: string | null;
    };

/**
 * The draft as it would be after the change: `text` replaces the main text, `per_platform` gives named platforms their own words (the others keep what they have:
 * their own text if they had one, else they follow the main text), `platforms` replaces the included set (omitted = unchanged). Pure.
 */
export function mergeUpdate(current: DraftSnapshot, args: Pick<UpdateDraftArgs, "text" | "per_platform" | "platforms">): { ok: true; tabs: Array<{ platform: PlatformId; linked: boolean; included: boolean; body?: string }>; included: PlatformId[] } | { ok: false; message: string } {
  if (args.platforms?.includes("threads") || args.per_platform?.threads !== undefined) return { ok: false, message: THREADS_REFUSAL };
  const cur = (p: PlatformId) => current.tabs.find((t) => t.platform === p && t.threadPosition === 0);
  const included: PlatformId[] = args.platforms !== undefined ? V1_PLATFORMS.filter((p) => args.platforms!.includes(p)) : V1_PLATFORMS.filter((p) => cur(p)?.included === true);
  if (included.length === 0) return { ok: false, message: "platforms is empty: name at least one of bluesky, x or linkedin." };
  for (const p of V1_PLATFORMS) {
    if (args.per_platform?.[p] !== undefined && !included.includes(p)) return { ok: false, message: `per_platform names ${p}, which is not one of this draft's platforms. Add it to platforms.` };
  }
  const tabs = PLATFORM_IDS.map((platform) => {
    const c = cur(platform);
    const isIncluded = included.includes(platform);
    const own = args.per_platform?.[platform as "bluesky" | "x" | "linkedin"];
    if (own !== undefined) return { platform, linked: false, included: isIncluded, body: own };
    if (c && !c.linked) return { platform, linked: false, included: isIncluded, body: c.body };
    return { platform, linked: true, included: isIncluded, body: undefined as string | undefined };
  });
  return { ok: true, tabs, included };
}

export function prepareUpdateFrom(current: DraftSnapshot, args: UpdateDraftArgs, base: { postId: string }, connected: ReadonlySet<PlatformId>, clientName: string | null): { kind: "refuse"; message: string } | PreparedUpdate {
  if (args.text !== undefined && args.text.trim() === "") return { kind: "refuse", message: "text is empty. Write the post first." };
  const noChange = args.text === undefined && args.per_platform === undefined && args.platforms === undefined && args.note === undefined && args.suggested_at === undefined;
  if (noChange) return { kind: "refuse", message: "Nothing to change: send at least one of text, per_platform, platforms, note or suggested_at." };
  const merged = mergeUpdate(current, args);
  if (!merged.ok) return { kind: "refuse", message: merged.message };
  const main = args.text ?? current.main;
  const finalOwn = merged.tabs.filter((t) => !t.linked && t.body !== undefined).map((t) => t.body as string);
  const xBody = merged.tabs.find((t) => t.platform === "x");
  const xText = merged.included.includes("x") ? (xBody && !xBody.linked ? (xBody.body as string) : main) : null;
  const size = sizeProblem([{ texts: [main, ...finalOwn], xText }]);
  if (size) return { kind: "refuse", message: size };
  const note = readNote(args.note);
  if (!note.ok) return { kind: "refuse", message: note.message };
  const when = readSuggestedTime(args.suggested_at, args.suggested_timezone);
  if (!when.ok) return { kind: "refuse", message: when.message };
  const v = normaliseDraftInput({ workspaceId: "", userId: "", clientRequestId: PLACEHOLDER_ID, baseRevision: null, main, tabs: merged.tabs });
  if (!v.ok) return { kind: "refuse", message: v.message };
  const bodies = Object.fromEntries(v.value.tabs.map((t) => [t.platform, t.body])) as Record<PlatformId, string>;
  const ruled = runRules(bodies, merged.included, connected);
  return {
    kind: "update",
    skip: false,
    postId: base.postId,
    baseRevision: args.base_revision,
    normalised: v.value,
    included: merged.included,
    cardTabs: ruled.cardTabs,
    note: note.note,
    suggested: when.value,
    clientName,
    problem: ruled.message,
  };
}

// ---- the entry the handler calls --------------------------------------------------------------------------------------------------------------------

export type PreparedWrite = PreparedCreate | PreparedUpdate;

export async function readConnected(db: Pick<Pool, "query">, workspaceId: string): Promise<Set<PlatformId>> {
  const r = await db.query("select distinct platform from connections where workspace_id = $1 and platform = any($2::text[])", [workspaceId, [...V1_PLATFORMS]]);
  return new Set(r.rows.map((x) => x.platform as PlatformId));
}

/** A cheap check that `update_draft` is about a draft this token's workspace made and nobody sent: anything else skips the rules (the transaction will say why, in words). */
async function updateTarget(db: Pick<Pool, "query">, workspaceId: string, postId: string): Promise<DraftSnapshot | null> {
  if (!UUID.test(postId)) return null;
  const snap = await readSnapshot(db, workspaceId, { postId });
  if (!snap) return null;
  const meta = await db.query("select 1 from post_ai_meta where workspace_id = $1 and post_id = $2", [workspaceId, postId]);
  if (meta.rowCount === 0) return null;
  if (snap.tabs.some((t) => t.status !== "draft")) return null;
  return snap;
}

/**
 * Called by handler.ts for create_drafts / update_draft BEFORE runCall (no transaction, no lock). `null` = the arguments do not fit the tool's shape: the
 * SDK answers with its own validation error and nothing is prepared. `refuse` = a size limit or a plain-words refusal that needs no transaction.
 */
export async function prepareWriteCall(db: Pick<Pool, "query">, token: VerifiedToken, tool: "create_drafts" | "update_draft", rawArgs: unknown, params: unknown, now: Clock = realClock): Promise<{ kind: "refuse"; message: string } | { kind: "ready"; prepared: PreparedWrite } | { kind: "shape" }> {
  const clientName = clientNameOf(params);
  if (tool === "create_drafts") {
    const parsed = createDraftsInput.safeParse(rawArgs);
    if (!parsed.success) return { kind: "shape" };
    // Only read the connections when an item leaves `platforms` out.
    const connected = parsed.data.items.some((i) => i.platforms === undefined) ? await readConnected(db, token.workspaceId) : new Set<PlatformId>();
    const p = prepareCreate(parsed.data.items, connected, clientName, now);
    return p.kind === "refuse" ? p : { kind: "ready", prepared: p };
  }
  const parsed = updateDraftInput.safeParse(rawArgs);
  if (!parsed.success) return { kind: "shape" };
  const current = await updateTarget(db, token.workspaceId, parsed.data.post_id);
  if (!current) return { kind: "ready", prepared: { kind: "update", skip: true, postId: parsed.data.post_id } };
  const connected = await readConnected(db, token.workspaceId);
  const p = prepareUpdateFrom(current, parsed.data, { postId: current.postId }, connected, clientName);
  return p.kind === "refuse" ? p : { kind: "ready", prepared: p };
}

