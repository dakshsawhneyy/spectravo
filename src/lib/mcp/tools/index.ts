// The tool list: a FIXED array (S-297 A4; work/builder/mcp-design.md 4.3 "the tool list is a fixed array in code and a test pins its names").
// Adding a tool means editing THIS array, `TOOL_NAMES` in tools/types.ts and the test that pins both: a `schedule_post` cannot appear unnoticed.
// A token's scope decides which tools exist for it: `read` sees the three read tools; `read_draft` sees those and the three draft tools. There is no scope, and no tool,
// that schedules, publishes, cancels, retries, connects an account or reads a secret.
import type { McpServer } from "@modelcontextprotocol/server";
import type { CapRefusal } from "@/lib/mcp/limits";
import { createDrafts } from "@/lib/mcp/tools/create-drafts";
import { discardDraft } from "@/lib/mcp/tools/discard-draft";
import { listAccounts } from "@/lib/mcp/tools/list-accounts";
import { getPostStatus, listPosts } from "@/lib/mcp/tools/read-posts";
import type { CallCtx, ToolDef, ToolName } from "@/lib/mcp/tools/types";
import { updateDraft } from "@/lib/mcp/tools/update-draft";
import type { TokenScope } from "@/lib/mcp/tokens";

export const MCP_TOOLS: readonly ToolDef[] = [listAccounts, createDrafts, updateDraft, discardDraft, listPosts, getPostStatus] as readonly ToolDef[];

/** True when a token of this scope may use this tool. */
export const scopeAllows = (scope: TokenScope, tool: Pick<ToolDef, "scope">): boolean => (tool.scope === "read" ? true : scope === "read_draft");
export const toolsForScope = (scope: TokenScope): ToolDef[] => MCP_TOOLS.filter((t) => scopeAllows(scope, t));
/** Names of the tools that write (they have the lower per-minute cap and the busy check). */
export const writeToolNames = (): ToolName[] => MCP_TOOLS.filter((t) => t.scope === "draft").map((t) => t.name);

/** What the one tool call of a request left behind: the call-log row and the caps read it. */
export type CallSink = { ok: boolean; code: string; nCreated: number; postIds: string[]; capRefusal: CapRefusal | null; failed: boolean; called: boolean };
export const newSink = (): CallSink => ({ ok: true, code: "ok", nCreated: 0, postIds: [], capRefusal: null, failed: false, called: false });

const NOT_ALLOWED = "This token cannot use that tool. Ask the owner for a token that can write drafts.";
const FAILED = "Something went wrong inside Spectravo. Nothing was saved.";

/** Registers the tools this token may use on a fresh server. A throw inside a tool becomes a fixed sentence (never the error's text) and marks the call failed, so the call is rolled back. */
export function registerTools(server: McpServer, ctx: CallCtx, sink: CallSink): void {
  for (const def of toolsForScope(ctx.token.scope)) {
    const register = server.registerTool.bind(server) as (name: string, config: unknown, cb: (args: unknown) => Promise<unknown>) => unknown;
    register(
      def.name,
      { title: def.title, description: def.description, inputSchema: def.inputSchema, annotations: def.annotations },
      async (args: unknown) => {
        // belt and braces: the scope was already used to decide what to register
        if (!scopeAllows(ctx.token.scope, def)) {
          sink.called = true;
          sink.ok = false;
          sink.code = "scope";
          return { content: [{ type: "text", text: NOT_ALLOWED }], isError: true };
        }
        try {
          const out = await def.run(args as never, ctx);
          sink.called = true;
          sink.ok = out.isError !== true;
          sink.code = out.code;
          sink.nCreated = out.nCreated ?? 0;
          sink.postIds = out.postIds ?? [];
          sink.capRefusal = out.capRefusal ?? null;
          return { content: [{ type: "text", text: out.text }], structuredContent: out.structured, isError: out.isError === true };
        } catch {
          sink.called = true;
          sink.failed = true;
          sink.ok = false;
          sink.code = "internal_error";
          return { content: [{ type: "text", text: FAILED }], isError: true };
        }
      },
    );
  }
}
