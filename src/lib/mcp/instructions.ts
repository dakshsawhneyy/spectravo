// What the AI client is told about this server in the handshake (S-297 A5; work/builder/mcp-design.md 1.2 last paragraph; research rule: the first 512
// characters must stand on their own, because some clients show only that much).
// Plain words, true of THIS server: it can write drafts and read; it cannot schedule or publish; the owner presses Schedule.
export const MCP_INSTRUCTIONS_HEAD =
  "Spectravo writes drafts, it does not publish. You can read the owner's accounts and posts and create or edit DRAFTS. You cannot schedule, post, delete a real post, connect an account or read a secret. " +
  "After you create drafts, tell the user to open the link in each result and press Schedule in Spectravo themselves; nothing goes out until they do.";

export const MCP_INSTRUCTIONS =
  `${MCP_INSTRUCTIONS_HEAD}\n\n` +
  "How to work: call list_accounts first to see which platforms are connected and each one's character limit. " +
  "Then create_drafts with one item per post: `text` is the main text, `per_platform` gives a platform its own words, `platforms` limits where a draft goes (bluesky, x, linkedin; Threads is not available). " +
  "`suggested_at` is only a suggestion for the owner; it never schedules anything. An item that is too long or empty is rejected and nothing is saved for it: the message names the platform and the limit, so shorten and send it again. " +
  "Send `request_id` (a UUID you make up) so a retry never makes a second draft. " +
  "update_draft and discard_draft only work on drafts you made that the owner has not touched since; if the owner has opened and saved the draft, make a new one instead. " +
  "list_posts and get_post_status show what happened to posts afterwards, in the app's own words.";
