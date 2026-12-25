// What the AI-token actions say (S-270). Pure (no server code), shared by src/app/mcp-actions.ts and, later, the Settings component.
// Every message is a fixed sentence: nothing typed by the person (not the password, not the code, not the token name) is ever put into one.
import { MCP_MAX_LIVE_TOKENS } from "@/lib/mcp/limits";

export type McpTokenState = {
  ok: boolean;
  message?: string;
  /** Only in the answer to a successful create: the plain token, shown ONCE. It is in no other answer, no URL and no log. */
  token?: string;
  /** Only in the answer to a successful create. */
  created?: { id: string; name: string; prefix: string; scope: "read" | "read_draft"; expiresAt: string };
};

export const MCP_TOKEN_MESSAGES = {
  wrong_password: "That password is not right.",
  bad_code: "That code did not work. Check that your phone's clock is correct and type the newest code.",
  locked: "Too many attempts. Wait about 15 minutes and try again.",
  signed_out: "You were signed out. Reload the page and sign in again.",
  bad_name: "Give the token a name of 1 to 80 characters (letters, numbers and spaces; no line breaks).",
  bad_scope: "Choose what the token may do: read only, or read and write drafts.",
  bad_expiry: "Choose how long the token lasts: 30, 90 or 365 days.",
  too_many: `You already have ${MCP_MAX_LIVE_TOKENS} AI tokens that work. Revoke one first.`,
  created: "Token made. Copy it now: it is shown only once and cannot be shown again.",
} as const;
