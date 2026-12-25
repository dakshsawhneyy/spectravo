import { PLATFORM_RULES, isPlatformId, xCost, xCostLines } from "@/platforms/rules";
import { listAccountsInput } from "@/lib/mcp/schemas";
import type { ToolDef } from "@/lib/mcp/tools/types";

// list_accounts (design 1.2): which platforms are connected, whether they can post, each one's character limit. EXPLICIT columns only (platform, label, status): no token,
// no key version, no scope text, no external account id is ever selected.
export const listAccounts: ToolDef<typeof listAccountsInput> = {
  name: "list_accounts",
  title: "List connected accounts",
  description:
    "Use this when you need to know which social accounts are connected to Spectravo, whether each can post right now, and its character limit, before you write drafts. " +
    "Don't use it to read posts (use list_posts) or to connect an account (only the owner can, in Spectravo).",
  scope: "read",
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: listAccountsInput,
  async run(_args, ctx) {
    const r = await ctx.tx.query("select platform, account_label, status from connections where workspace_id = $1 order by platform, created_at, id", [ctx.token.workspaceId]);
    const accounts = r.rows
      .filter((x) => isPlatformId(x.platform))
      .map((x) => {
        const platform = x.platform as "bluesky" | "x" | "linkedin" | "threads";
        const status = x.status as string;
        return {
          platform,
          label: x.account_label as string,
          status,
          can_post: status === "active",
          limit: PLATFORM_RULES[platform].limit,
          // X charges per post: the app's own estimate sentence, verbatim (never a money text of ours)
          ...(platform === "x" ? { cost_note: xCostLines(xCost("")).short } : {}),
        };
      });
    const lines = accounts.map((a) => `- ${PLATFORM_RULES[a.platform].label} (${a.label}): ${a.status}${a.can_post ? "" : ", cannot post until the owner reconnects it"}, limit ${a.limit} characters${"cost_note" in a ? `. ${a.cost_note}` : ""}`);
    return {
      text: accounts.length ? `${accounts.length} connected ${accounts.length === 1 ? "account" : "accounts"}:\n${lines.join("\n")}` : "No account is connected yet. You can still write drafts; the owner connects accounts in Spectravo.",
      structured: { accounts },
      code: "ok",
    };
  },
};
