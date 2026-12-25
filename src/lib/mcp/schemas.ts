// The input shapes of the tools (S-297 A4; work/builder/mcp-design.md 1.2). zod 4 (the SDK's own dependency). Every object is STRICT: a key nobody listed is an error,
// so a `status`, a `scheduled_at` or any other field smuggled into an item never reaches the code (design K1). The limits that need a plain sentence (item count,
// text size, the X text limit, Threads) are NOT written here: they are checked in code (limits.ts sizeProblem, prepare.ts), so the AI reads our words, not a schema error.
import { z } from "zod";
import { VARIANT_STATUSES } from "@/db/schema";

/** `threads` is accepted by the SHAPE so that the code can refuse it with its own sentence (design 1.2, rev1 F10). */
export const PLATFORM_NAMES = ["bluesky", "x", "linkedin", "threads"] as const;
const platform = z.enum(PLATFORM_NAMES);

const perPlatform = z
  .strictObject({
    bluesky: z.string().optional(),
    x: z.string().optional(),
    linkedin: z.string().optional(),
    threads: z.string().optional(),
  })
  .describe("Own words for a platform that needs different text from the main text. Platforms not named here use the main text.");

const textField = z.string().describe("The main text of the post. Plain text.");
const platformsField = z.array(platform).describe("Where the draft goes: bluesky, x, linkedin. Omit to use every connected account. Threads is not available and is refused.");
const suggestedAt = z.string().describe("A time you SUGGEST to the owner, ISO 8601 with an offset (2026-12-25T09:00:00+05:30), or a local time (2026-12-25T09:00) together with suggested_timezone. Nothing is scheduled by it.");
const suggestedTz = z.string().describe("An IANA time zone name such as Asia/Kolkata. Only used when suggested_at has no offset.");
const noteField = z.string().describe("Why this post, one line, at most 280 characters. Shown to the owner next to the draft.");

export const createItem = z.strictObject({
  text: textField,
  per_platform: perPlatform.optional(),
  platforms: platformsField.optional(),
  suggested_at: suggestedAt.optional(),
  suggested_timezone: suggestedTz.optional(),
  note: noteField.optional(),
  request_id: z.string().optional().describe("A UUID you make up. Sending the same request_id again with the same content returns the same draft instead of making a second one."),
});
export const createDraftsInput = z.strictObject({ items: z.array(createItem).min(1).describe("One entry per post. At most 20 per call.") });
export type CreateDraftsArgs = z.infer<typeof createDraftsInput>;
export type CreateItemArgs = z.infer<typeof createItem>;

export const updateDraftInput = z.strictObject({
  post_id: z.string().describe("The post_id of a draft you made."),
  base_revision: z.number().int().min(1).describe("The revision from the answer that created or last updated this draft."),
  text: textField.optional(),
  per_platform: perPlatform.optional(),
  platforms: platformsField.optional(),
  suggested_at: suggestedAt.optional(),
  suggested_timezone: suggestedTz.optional(),
  note: noteField.optional(),
});
export type UpdateDraftArgs = z.infer<typeof updateDraftInput>;

export const discardDraftInput = z.strictObject({
  post_id: z.string().describe("The post_id of a draft you made."),
  base_revision: z.number().int().min(1).describe("The revision from the answer that created or last updated this draft."),
});
export type DiscardDraftArgs = z.infer<typeof discardDraftInput>;

export const listAccountsInput = z.strictObject({});

export const listPostsInput = z.strictObject({
  status: z.enum(VARIANT_STATUSES).optional().describe("Only posts with a platform in this state. draft = a post nothing was ever done with."),
  from: z.string().optional().describe("Only posts with a scheduled time at or after this (ISO 8601 with an offset)."),
  to: z.string().optional().describe("Only posts with a scheduled time before this (ISO 8601 with an offset)."),
  limit: z.number().int().min(1).max(50).optional().describe("How many posts, 1 to 50. Default 20."),
  cursor: z.string().optional().describe("next_cursor from the previous answer."),
});
export type ListPostsArgs = z.infer<typeof listPostsInput>;

export const getPostStatusInput = z.strictObject({ post_id: z.string().describe("The post_id to look at.") });
export type GetPostStatusArgs = z.infer<typeof getPostStatusInput>;
