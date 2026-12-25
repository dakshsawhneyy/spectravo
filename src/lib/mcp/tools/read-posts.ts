import { firstChars, SNIPPET_CHARS } from "@/lib/mcp/card";
import { MCP_LIST_ROWS_MAX } from "@/lib/mcp/limits";
import { composeUrl } from "@/lib/mcp/links";
import { decodeCursor, listPostRows, loadPostRow, loadTabs, platformLabel, type PostRow, type TabState } from "@/lib/mcp/post-read";
import { getPostStatusInput, listPostsInput } from "@/lib/mcp/schemas";
import type { ToolDef, ToolOutput } from "@/lib/mcp/tools/types";

const DEFAULT_LIMIT = 20;
const iso = (s: string | undefined): Date | { error: string } | undefined => {
  if (s === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s.trim())) return { error: "must be an ISO 8601 time with an offset, for example 2026-12-25T09:00:00+05:30" };
  const d = new Date(s.trim().replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? { error: "is not a real date and time" } : d;
};

const tabLine = (t: TabState): string => `${platformLabel(t.platform)}: ${t.label}${t.included ? "" : " (not included)"}`;

function postJson(row: PostRow, tabs: TabState[], base: string) {
  return {
    post_id: row.postId,
    snippet: firstChars(row.main, SNIPPET_CHARS),
    revision: row.revision,
    ai_draft: row.ai,
    // the AI may still change or discard it: made by this server, the owner has not saved since, nothing scheduled
    ai_editable: row.aiEditable,
    updated_at: row.updatedAt,
    tabs,
    open_url: composeUrl(base, row.postId),
  };
}

// list_posts (design 1.2): one page of posts, newest edit first, with the app's own state word per platform. Own SQL (post-read.ts), no platform error text.
export const listPosts: ToolDef<typeof listPostsInput> = {
  name: "list_posts",
  title: "List posts",
  description:
    "Use this when you need to see which posts exist and what state each platform is in (draft, scheduled, live, failed, missed, ...), for example to find a draft you made earlier or to avoid repeating a post. Newest edit first; 20 per page, 50 at most; pass next_cursor to get more. " +
    "Don't use it to change anything: there is no tool here that schedules, publishes or cancels.",
  scope: "read",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: listPostsInput,
  async run(args, ctx): Promise<ToolOutput> {
    const bad = (m: string): ToolOutput => ({ text: m, structured: { message: m }, isError: true, code: "refused" });
    const from = iso(args.from);
    const to = iso(args.to);
    if (from && "error" in from) return bad(`from ${from.error}.`);
    if (to && "error" in to) return bad(`to ${to.error}.`);
    let cursor: { ts: string; id: string } | undefined;
    if (args.cursor !== undefined) {
      const c = decodeCursor(args.cursor);
      if (!c) return bad("cursor is not a cursor from an earlier answer. Leave it out to start from the newest post.");
      cursor = c;
    }
    const limit = Math.min(args.limit ?? DEFAULT_LIMIT, MCP_LIST_ROWS_MAX);
    const page = await listPostRows(ctx.tx, ctx.token.workspaceId, { status: args.status, from: from as Date | undefined, to: to as Date | undefined, cursor, limit });
    const tabsBy = await loadTabs(ctx.tx, ctx.token.workspaceId, page.rows.map((r) => r.postId));
    const items = page.rows.map((r) => postJson(r, tabsBy.get(r.postId) ?? [], ctx.base));
    const lines = items.map((i) => `- ${i.snippet || "(no text)"} [${i.tabs.filter((t) => t.included).map(tabLine).join("; ")}]${i.ai_draft ? " (AI draft)" : ""}: ${i.open_url}`);
    return {
      text: items.length ? `${items.length} post${items.length === 1 ? "" : "s"}${page.next ? " (more: use next_cursor)" : ""}:\n${lines.join("\n")}` : "No posts match.",
      structured: { items, next_cursor: page.next },
      code: "ok",
    };
  },
};

// get_post_status (design 1.2): one post, per platform, in the app's own words; includes the honest states ("not sure yet", "missed, nothing was posted late", "paused: login ended").
export const getPostStatus: ToolDef<typeof getPostStatusInput> = {
  name: "get_post_status",
  title: "Get a post's status",
  description:
    "Use this when you need the exact state of one post on each platform: scheduled (and when), live (with the link), failed, missed, paused, or not sure yet, in the app's own words. " +
    "Don't use it to retry, reschedule or post: you cannot, and the owner does that in Spectravo.",
  scope: "read",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: getPostStatusInput,
  async run(args, ctx): Promise<ToolOutput> {
    const row = await loadPostRow(ctx.tx, ctx.token.workspaceId, args.post_id);
    if (!row) return { text: "No post with that post_id.", structured: { message: "No post with that post_id." }, isError: true, code: "not_found" };
    const tabs = (await loadTabs(ctx.tx, ctx.token.workspaceId, [row.postId])).get(row.postId) ?? [];
    const post = postJson(row, tabs, ctx.base);
    const lines = tabs.map((t) => `- ${tabLine(t)}: ${t.detail}${t.live_url ? ` ${t.live_url}` : ""}`);
    return { text: `${post.snippet || "(no text)"}\n${lines.join("\n")}`, structured: { post }, code: "ok" };
  },
};
