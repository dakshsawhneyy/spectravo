// What a docs page is made of. Content is data (src/lib/docs/content/*.ts); the components only draw it.
// Every string may use the inline format of ./inline.ts.
export type Block =
  | { t: "p"; text: string }
  | { t: "h2"; id: string; text: string }
  | { t: "steps"; items: string[] }
  | { t: "list"; items: string[] }
  /** Something to type, or output to expect. `lines` are shown as written. */
  | { t: "code"; caption?: string; lines: string[] }
  /** A box. "today" = what is true today; "untested" = nobody has run this; "careful" = something that can lose data or a secret. */
  | { t: "note"; tone: "today" | "untested" | "careful"; title: string; text: string }
  | { t: "table"; head: string[]; rows: string[][] }
  /** The app's own words, quoted exactly. `fact` is an id in app-facts.ts. */
  | { t: "app"; caption: string; fact: string; /** values for ${name} in the app's sentence */ fill?: Record<string, string> };

export type DocSlug = "install" | "where-to-run" | "connect-bluesky" | "connect-linkedin" | "connect-x" | "troubleshooting";

export type DocPageInfo = {
  slug: DocSlug;
  /** path under the site root, with the trailing slash the static export writes (no base path in it) */
  path: string;
  /** the one H1 */
  h1: string;
  /** <title> */
  title: string;
  /** meta description */
  description: string;
  /** short link text (footer, index) */
  linkText: string;
  /** the one-line summary on the docs front page */
  summary: string;
};

export type DocPage = DocPageInfo & {
  /** the short opening paragraph */
  lead: string;
  blocks: Block[];
};
