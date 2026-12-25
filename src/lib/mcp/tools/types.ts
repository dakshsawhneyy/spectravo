// What a tool is, and what the call around it carries (S-297 A4; work/builder/mcp-design.md 1.2).
// A tool is a plain object in a FIXED array (tools/index.ts): there is no way to add one without editing that array and the test that pins its names.
import type { PoolClient } from "pg";
import type { ZodType, z } from "zod";
import type { CapRefusal } from "@/lib/mcp/limits";
import type { PreparedWrite } from "@/lib/mcp/prepare";
import type { VerifiedToken } from "@/lib/mcp/tokens";

export const TOOL_NAMES = ["list_accounts", "create_drafts", "update_draft", "discard_draft", "list_posts", "get_post_status"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

/** `read` tools need a token of scope `read` or `read_draft`; `draft` tools need `read_draft` (there is no scope that can schedule or publish). */
export type ToolScope = "read" | "draft";

/** Everything a tool may use. The transaction is the call's own (run-call.ts): the token's row is locked and the caps are counted. */
export type CallCtx = {
  tx: PoolClient;
  token: VerifiedToken;
  /** Address of the app, for links (`links.ts`). */
  base: string;
  /** What the rules step (prepare.ts) made BEFORE the transaction, or null. */
  prepared: PreparedWrite | null;
  /** `params` of the JSON-RPC request (only to read the client's own label from `_meta`). */
  params: unknown;
};

export type ToolOutput = {
  /** What a terminal shows. */
  text: string;
  /** What a client may draw. */
  structured: Record<string, unknown>;
  isError?: boolean;
  /** The short word for the call log (never a message). */
  code: string;
  nCreated?: number;
  postIds?: string[];
  /** A cap reached INSIDE the transaction: the call is refused as a whole and writes nothing (not even a call-log row). */
  capRefusal?: CapRefusal;
};

export type ToolDef<S extends ZodType = ZodType> = {
  name: ToolName;
  title: string;
  /** "Use this when... / Don't use for..." */
  description: string;
  scope: ToolScope;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false };
  inputSchema: S;
  run: (args: z.output<S>, ctx: CallCtx) => Promise<ToolOutput>;
};
