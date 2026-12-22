// The words on the counter page: what each limit means, how this tool counts, and what is only an estimate.
// Kept apart from the numbers (counter.ts) and from the layout (components/tools) so a restyle, or a corrected sentence, touches one place.
//
// Rule for every sentence here: true today, or said to be unknown/estimated. Where a platform's own page does not say how it counts
// something, the text says that, and says what this tool assumes instead.
import type { PlatformId } from "@/platforms/rules";

/** When the platforms' own pages were last read for these rules (the app's rules files still carry their own, older date). Update it only when they are re-read. */
export const RULES_READ_ON = "22 Dec 2026";

export type PlatformCopy = {
  name: string;
  /** one line: the limit in plain words */
  limit: string;
  /** how the platform counts, in plain words */
  how: string[];
  /** what THIS tool assumes where the platform does not say */
  assumes: string[];
  /** what is only an estimate here */
  estimate: string;
  source: { label: string; url: string };
};

export const PLATFORM_COPY: Record<PlatformId, PlatformCopy> = {
  x: {
    name: "X",
    limit: "280 on X, but not every character counts as 1.",
    how: [
      "Most letters, numbers and spaces count 1. Emoji and Chinese, Japanese or Korean characters count 2. So do a few symbols (…, •, € and ™) and the invisible marks that switch the writing direction.",
      "Every link counts 23, however long it is (a short link counts 23 too). A web address without https://, like example.com, is counted as a link as well.",
    ],
    assumes: ["Accents typed as a separate mark are joined to their letter before counting, as X does."],
    estimate:
      "The counting code is X's own library, version 3.1.0 from 2020. Emoji newer than that can be counted as more than X counts them, so the number can be too high, not too low. X can change its rules at any time.",
    source: { label: "X: counting characters", url: "https://docs.x.com/fundamentals/counting-characters" },
  },
  bluesky: {
    name: "Bluesky",
    limit: "300 characters as you see them. A second limit of 3,000 bytes only matters for very long text or some scripts.",
    how: [
      "A character here is what you see as one: a family emoji or a letter with an accent counts 1, even when it is made of several pieces underneath.",
      "The second limit counts the space the text takes up. Plain English never gets near it. Some scripts (Devanagari, for example) and emoji use many bytes each, so they can hit it first.",
    ],
    assumes: [
      "Links are counted in full, letter by letter. The Bluesky app itself shortens how a long link looks while you type (we read its code on 5 Dec 2026), so for the same text it can show a smaller number than this page does. Full length is the safe number.",
    ],
    estimate: "Counted with your browser's built-in text rules. A very new emoji that your browser does not know yet may be counted as several characters.",
    source: { label: "Bluesky: post record definition", url: "https://github.com/bluesky-social/bsky/blob/main/lexicons/app/bsky/feed/post.json" },
  },
  threads: {
    name: "Threads",
    limit: "500, and emoji count by their size in bytes, not as 1.",
    how: [
      "Meta's page says an emoji counts as the number of bytes it takes up, so a simple smiley counts 4 and a post that looks short can be refused. Other characters count 1.",
      "A post can have 5 different links at most. Threads reads only one topic tag (#tag); extra tags stay plain text.",
    ],
    assumes: [
      "Meta does not say how an emoji made of several emoji (a family, for example) is counted. We count it whole, as its full size in bytes (18 for a family), which can be too high but not too low.",
      "Meta does not say whether links count in full. We count them in full.",
      "Meta does not say how a letter plus a separate accent mark is counted. We count it as 1.",
    ],
    estimate: "Not checked against a live Threads account. Treat the number as the cautious reading of Meta's page.",
    source: { label: "Threads: posts", url: "https://developers.facebook.com/documentation/threads/posts" },
  },
  linkedin: {
    name: "LinkedIn",
    limit: "3,000 characters.",
    how: [
      "We count each character as 1; an emoji made of several parts counts each part.",
      "A tool that posts to LinkedIn through its developer interface has to put a backslash before 15 special characters ( | { } @ [ ] ( ) < > # \\ * _ ~ ). That makes the text longer, so the page shows the length after that as a second number when it differs.",
    ],
    assumes: ["LinkedIn's documents do not say whether the 3,000 applies before or after those backslashes, so the page only warns about it and never blocks."],
    estimate:
      "3,000 is from LinkedIn's developer page for posts. How LinkedIn's own box counts emoji and when it cuts a post with \"see more\" is not documented, so this page says nothing about the \"see more\" cut.",
    source: { label: "LinkedIn: share posts (developer docs)", url: "https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/ugc-post-api" },
  },
};

/**
 * The counting sentence on the thread splitter page, in plain words (the counter page has the long version). Kept here, not in the component, so a test
 * can hold it to the same rules as the rest of the copy: no jargon, numbers that are the app's numbers.
 */
export const THREAD_COUNT_NOTE =
  "on X emoji and Chinese, Japanese and Korean characters count 2 and every link counts 23; on Bluesky 300 characters as you see them, plus a second limit of 3,000 bytes, which is about the space the text takes up and only matters for very long text, links counted in full.";
