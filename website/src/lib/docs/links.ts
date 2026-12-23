// Where the docs pages may point, and the check that they point nowhere else.
//   [text](/docs/x/)   a page of this site: must be one of the docs pages (or the home page)
//   [text](repo:path)  a file of Spectravo's repository on the main branch: shown as REPO_URL/blob/main/path; the file must exist (checked in tests)
//   [text](https://..) another site: must be on verified-links.json
import list from "./verified-links.json";
import { linksIn } from "./inline";

export type VerifiedLink = { url: string; checkedOn: string; checkedBy: string; says: string; mustContain: string[] };
export const VERIFIED_LINKS: readonly VerifiedLink[] = list.sources;

export type LinkKind = "site" | "repo" | "outside" | "bad";

export function linkKind(href: string, sitePaths: readonly string[], verified: readonly VerifiedLink[] = VERIFIED_LINKS): LinkKind {
  if (href.startsWith("repo:")) return /^repo:[A-Za-z0-9._/-]+$/.test(href) && !href.includes("..") ? "repo" : "bad";
  if (href.startsWith("/")) return sitePaths.includes(href) ? "site" : "bad";
  if (/^https:\/\//.test(href)) return verified.some((v) => v.url === href) ? "outside" : "bad";
  return "bad";
}

/** Every link of every string given that is not allowed (empty list = all fine). */
export function badLinks(strings: readonly string[], sitePaths: readonly string[], verified: readonly VerifiedLink[] = VERIFIED_LINKS): string[] {
  return strings.flatMap((s) => linksIn(s)).filter((h) => linkKind(h, sitePaths, verified) === "bad");
}

/** The repository path of a repo: link ("repo:docs/install.md" -> "docs/install.md"). */
export const repoPathOf = (href: string) => href.replace(/^repo:/, "");
