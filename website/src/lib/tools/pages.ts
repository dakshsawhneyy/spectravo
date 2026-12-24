// The free tool pages: where they live, what they are called. One list, read by the pages' metadata, the footer link and the export check.
// Paths have NO base path in them (add `withBase()` on the server side: the client bundle does not see SITE_BASE_PATH).
export type ToolPage = {
  slug: "character-counter" | "thread-splitter";
  /** path under the site root, with the trailing slash the static export writes */
  path: string;
  /** the one H1 on the page */
  h1: string;
  /** <title> */
  title: string;
  /** meta description: says only what the page does today */
  description: string;
  /** short link text */
  linkText: string;
};

export const TOOL_PAGES: readonly ToolPage[] = [
  {
    slug: "character-counter",
    path: "/tools/character-counter/",
    h1: "Character counter for X, Bluesky, Threads and LinkedIn",
    title: "Character counter for X, Bluesky, Threads, LinkedIn | Spectravo",
    description:
      "Type once and see how X, Bluesky, Threads and LinkedIn each count it, including emoji and links. Free, runs in your browser, nothing you type is sent anywhere.",
    linkText: "Character counter",
  },
  {
    slug: "thread-splitter",
    path: "/tools/thread-splitter/",
    h1: "Thread splitter for X and Bluesky, with posts you can edit",
    title: "Thread splitter for X and Bluesky, editable posts | Spectravo",
    description:
      "Split a long text into posts for X or Bluesky, then edit, merge, split and reorder each post with a live count. Free, runs in your browser, never posts for you.",
    linkText: "Thread splitter",
  },
];

export const toolPage = (slug: ToolPage["slug"]): ToolPage => {
  const p = TOOL_PAGES.find((t) => t.slug === slug);
  if (!p) throw new Error(`unknown tool page ${slug}`);
  return p;
};
