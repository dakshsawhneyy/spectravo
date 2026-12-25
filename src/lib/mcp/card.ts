// The result card (S-297 A5; work/builder/mcp-design.md section 5): what a draft tool answers with. Pure: no database, no clock, no environment.
//
// A client draws a card if it wants to (`structuredContent`); every client gets the plain-text summary (`text`), which reads well in a terminal. Rules the
// tests pin, each from the design:
//   * `status` is the word "draft" and `summary.scheduled` is the number 0: a card is never able to say Scheduled (they are literals here, not parameters);
//   * the "thumbnail" is a TEXT tile (title, snippet, platform badges): v1 has no media;
//   * the X estimate is `xCostLines(xCost(text)).short` verbatim (the app's own sentence, stale note included); this file never builds money text;
//   * a tab the item does not include has `included: false` and NO counts, because no rule ran for it;
//   * every string is plain text: nothing here builds HTML or a markdown link, and a link is only ever `<base>/compose/<uuid>` or `<base>/`.
import { composeUrl, homeUrl } from "@/lib/mcp/links";
import { PLATFORM_RULES, type PlatformId, type Problem } from "@/platforms/rules";

export const TITLE_CHARS = 80;
export const SNIPPET_CHARS = 140;

export type TabCard = {
  platform: PlatformId;
  included: boolean;
  connected: boolean;
  used?: number;
  limit?: number;
  ok?: boolean;
  problems?: Problem[];
  /** X only, and only when X is included. */
  estimated_cost?: string;
};

export type Card = {
  /** Position of the item in the call (create_drafts only). */
  index?: number;
  post_id: string;
  status: "draft";
  /** create_drafts only: this item was already saved by an earlier call with the same request_id; nothing was written now. */
  replayed?: boolean;
  tile: { title: string; snippet: string; badges: PlatformId[] };
  tabs: TabCard[];
  suggested_at: string | null;
  suggested_timezone: string | null;
  note: string | null;
  revision: number;
  open_url: string;
};

export type CardInput = {
  index?: number;
  postId: string;
  replayed?: boolean;
  main: string;
  tabs: TabCard[];
  suggestedAt: Date | null;
  suggestedTimezone: string | null;
  note: string | null;
  revision: number;
};

/** The first `max` characters (whole code points, never half a surrogate pair), whitespace runs folded into one space. Plain text in, plain text out. */
export function firstChars(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return Array.from(flat).slice(0, max).join("");
}

export function shapeCard(i: CardInput, base: string): Card {
  return {
    ...(i.index === undefined ? {} : { index: i.index }),
    post_id: i.postId,
    status: "draft",
    ...(i.replayed ? { replayed: true } : {}),
    tile: { title: firstChars(i.main, TITLE_CHARS), snippet: firstChars(i.main, SNIPPET_CHARS), badges: i.tabs.filter((t) => t.included).map((t) => t.platform) },
    // a tab the item does not include has no counts: no rule ran for it (design 5.2, rev3 N7), whatever the caller passed
    tabs: i.tabs.map((t) => (t.included ? t : { platform: t.platform, included: false, connected: t.connected })),
    suggested_at: i.suggestedAt ? i.suggestedAt.toISOString() : null,
    suggested_timezone: i.suggestedTimezone,
    note: i.note,
    revision: i.revision,
    open_url: composeUrl(base, i.postId),
  };
}

export type Rejected = { index: number; message: string };

export type CreateSummary = { count: number; created: number; rejected: number; replayed: number; platforms: PlatformId[]; scheduled: 0 };

export const NEXT_STEP = "Open the link and press Schedule in Spectravo. Nothing is scheduled or published.";

const label = (p: PlatformId): string => PLATFORM_RULES[p].label;
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** One line per card for a terminal: the title and, per included platform, how much of the limit it uses. */
function cardLine(c: Card): string {
  const parts = c.tabs.filter((t) => t.included).map((t) => (t.used === undefined ? label(t.platform) : `${label(t.platform)} ${t.used}/${t.limit}`));
  return `- ${c.tile.title || "(no text)"} [${parts.join(", ")}]${c.replayed ? " (already saved)" : ""}: ${c.open_url}`;
}

export function shapeCreateResult(cards: Card[], rejected: Rejected[], base: string): { structured: { summary: CreateSummary; cards: Card[]; rejected: Rejected[]; open_all_url: string; next_step: string }; text: string } {
  const platforms = (["bluesky", "x", "linkedin", "threads"] as const).filter((p) => cards.some((c) => c.tabs.some((t) => t.platform === p && t.included)));
  const replayed = cards.filter((c) => c.replayed).length;
  const summary: CreateSummary = { count: cards.length, created: cards.length - replayed, rejected: rejected.length, replayed, platforms: [...platforms], scheduled: 0 };
  const openAll = homeUrl(base);
  const head =
    cards.length === 0
      ? "No draft was saved."
      : `Created ${plural(summary.created, "draft", "drafts")}${platforms.length ? ` for ${platforms.map(label).join(", ")}` : ""}${replayed ? ` (${replayed} already saved earlier, nothing written for them)` : ""}.`;
  const lines = [
    `${head} Nothing is scheduled. Open them: ${openAll}`,
    ...cards.map(cardLine),
    ...rejected.map((r) => `Not saved: item ${r.index + 1}: ${r.message}`),
    NEXT_STEP,
  ];
  return { structured: { summary, cards, rejected, open_all_url: openAll, next_step: NEXT_STEP }, text: lines.join("\n") };
}

/** The answer of update_draft: ONE card. */
export function shapeUpdateResult(card: Card, replayed: boolean): { structured: { card: Card; updated: boolean; replayed: boolean; next_step: string }; text: string } {
  const head = replayed ? "That change was already saved; nothing was written." : "Draft updated.";
  return { structured: { card, updated: !replayed, replayed, next_step: NEXT_STEP }, text: `${head} Nothing is scheduled.\n${cardLine(card)}\n${NEXT_STEP}` };
}
