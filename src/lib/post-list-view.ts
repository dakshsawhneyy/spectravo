// What one row of the post list says (M4 S3b-safety, N4). Pure: no database, no clock of its own.
//
// One row = one POST. Its chips = one per tab, so a post with four tabs is ONE row with four chips:
//   "Bluesky · Scheduled Mon, 7 Dec 2026, 09:00"   "X · Coming soon"   "LinkedIn · Switched off"   "Threads · Coming soon"
// Only tabs on the calendar (connected AND included) decide the row's state. A tab with no account or switched off is never
// called a "draft" next to scheduled ones (design 1c). The words for "no account" come from platform-status (S-099), the same as the composer.
import type { PostListItem, PostListTab } from "@/lib/post-view";
import { noAccountWords } from "@/lib/platform-status";
import { describeVariant, type ShownState } from "@/lib/status";
import { formatInZone } from "@/lib/schedule-time";
import { PLATFORM_RULES } from "@/platforms/rules";

export type RowChip = { key: string; platform: PostListTab["platform"]; text: string; state: ShownState | "draft" | "muted" };
export type RowSummary = {
  postId: string;
  title: string;
  /** What the row's buddy says. */
  state: ShownState | "draft";
  /** A short line under the title ("2 of 4 places on the calendar"), or null. */
  when: string | null;
  href: string;
  chips: RowChip[];
};

// The state that matters most wins the row. A failure is never hidden behind a success.
const PRIORITY: Array<ShownState | "draft"> = ["failed", "missed", "paused", "unknown", "publishing", "retrying", "queued", "scheduled", "cancelled", "live", "draft"];

export function firstLine(text: string, max = 90): string {
  const line = text.trim().split(/\r?\n/)[0] ?? "";
  if (!line) return "Untitled draft";
  return line.length > max ? `${line.slice(0, max - 1).trim()}\u2026` : line;
}

// The title is the first line of what the post says. But once a tab has left draft, the main text can be edited
// afterwards (copy-only tabs stay editable) and then it is NOT what went out or what will go out. Then the row
// names the text of the first tab that left draft, so "Bluesky · Live" never sits next to words Bluesky never got.
export function rowTitle(item: PostListItem): string {
  const sent = item.tabs.filter((t) => t.status !== "draft");
  if (sent.length > 0 && sent.some((t) => t.body !== item.main)) return firstLine(sent[0].body);
  return firstLine(item.main);
}

export function summarizePost(item: PostListItem, opts: { graceMinutes: number; maxAttempts: number; now?: Date }): RowSummary {
  const chips: RowChip[] = [];
  const states: Array<ShownState | "draft"> = [];
  let next: Date | null = null;
  let nextZone: string | null = null;
  for (const t of item.tabs) {
    const name = t.platform ? PLATFORM_RULES[t.platform].label : "A tab";
    if (!t.connected) {
      chips.push({ key: t.variantId, platform: t.platform, text: `${name} · ${noAccountWords(t.platform).chip}`, state: "muted" });
      continue;
    }
    if (!t.included) {
      chips.push({ key: t.variantId, platform: t.platform, text: `${name} · Switched off`, state: "muted" });
      continue;
    }
    if (t.status === "draft") {
      states.push("draft");
      chips.push({ key: t.variantId, platform: t.platform, text: `${name} · Draft`, state: "draft" });
      continue;
    }
    const s = describeVariant({
      status: t.status,
      externalUrl: t.externalUrl,
      attempt: t.attemptStatus ? { status: t.attemptStatus, errorMessage: t.attemptError } : null,
      scheduledAt: t.scheduledAt,
      scheduledTimezone: t.scheduledTimezone,
      retryAt: t.retryAt,
      attemptCount: t.attemptCount,
      maxAttempts: opts.maxAttempts,
      graceMinutes: opts.graceMinutes,
      now: opts.now,
      platform: t.platform ?? undefined,
    });
    const at = t.retryAt ?? t.scheduledAt;
    const withTime = (s.state === "scheduled" || s.state === "retrying") && at ? ` ${formatInZone(at, t.scheduledTimezone)}` : "";
    states.push(s.state);
    chips.push({ key: t.variantId, platform: t.platform, text: `${name} · ${s.label}${withTime}`, state: s.state });
    if ((s.state === "scheduled" || s.state === "retrying") && at && (!next || at < next)) {
      next = at;
      nextZone = t.scheduledTimezone;
    }
  }
  const state = states.length === 0 ? "draft" : (PRIORITY.find((p) => states.includes(p)) ?? "draft");
  const onCalendar = states.length;
  // Nothing on the calendar: say WHY in plain words (the same words as the composer), never "copy only".
  const whyNothing = item.tabs.some((t) => !t.connected && noAccountWords(t.platform).kind === "connect")
    ? "Nothing is sent: Bluesky is not connected"
    : item.tabs.some((t) => t.connected)
      ? "Nothing is sent: every platform is switched off"
      : "Nothing is sent: Spectravo cannot post to these platforms yet";
  const when =
    onCalendar === 0
      ? whyNothing
      : next
        ? `Next: ${formatInZone(next, nextZone)}`
        : state === "draft"
          ? "Draft"
          : null;
  return { postId: item.postId, title: rowTitle(item), state, when, href: item.allDraft ? `/compose/${item.postId}` : `/posts/${item.postId}`, chips };
}

/**
 * What the empty list of posts says (S6, "empty states that teach"): what a first post is for, the one next step, and, when no account is
 * connected, the second step. Plain words. `lead` is followed by a link "Write your first post" and then `after`.
 */
export function emptyListWords(bluesky: "active" | "reconnect" | "none"): { lead: string; link: string; after: string } {
  const how = ": you see how it looks on each platform before anything is sent.";
  return {
    lead: "No posts yet.",
    link: "Write your first post",
    // a login that stopped working is not "not connected": the card above says \"reconnect\", so the list says it too (S-131 I2)
    after: bluesky === "active" ? how : bluesky === "reconnect" ? `${how} To send it, reconnect Bluesky above.` : `${how} To send it, connect Bluesky above.`,
  };
}
