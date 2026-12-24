// Where the report card lives and what it is called: ONE place (scope Q3: the name and address are Daksh's choice; "report card" is his own word).
// No base path in the path (the page adds `withBase()`).
export const RECORD_PATH = "/report-card/";
export const RECORD_PAGE = {
  path: RECORD_PATH,
  h1: "The record of my own Spectravo",
  title: "Report card: my own Spectravo's record | Spectravo",
  description: "Posts sent, posts that did not go out, posts we were not sure about and every incident we know about, from one person's own use. Whole numbers, updated by hand.",
} as const;
