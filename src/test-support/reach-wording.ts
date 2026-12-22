// F15: Spectravo never claims what it cannot prove about reach. These phrases must not appear in
// the app, the website or the README. The patterns are spelled with a bracket in each phrase so this
// file does not match its own patterns (a plain spelling would be flagged by the scan).
import { join } from "node:path";
import { listFiles, readText } from "@/test-support/source-scan";

export const REACH_CLAIM_PATTERN = /maxim[u]m reach|maximi[sz]e reach|boost (your )?reach|more engagemen[t]|optimi[sz]ed for reach/i;

export type ReachHit = { file: string; line: number; text: string };

/** Looks in src/, website/ and README.md under `root` (a missing folder is fine). */
export function findReachClaims(root: string): ReachHit[] {
  const files = [
    ...listFiles(root, join(root, "src"), /\.(ts|tsx|md|mdx|json|css|html)$/),
    ...listFiles(root, join(root, "website"), /\.(ts|tsx|md|mdx|json|css|html|astro|txt)$/),
    ...listFiles(root, root, /^README\.md$/).filter((f) => f === "README.md"),
  ];
  const hits: ReachHit[] = [];
  for (const file of files) {
    readText(root, file)
      .split(/\r?\n/)
      .forEach((text, i) => {
        if (REACH_CLAIM_PATTERN.test(text)) hits.push({ file, line: i + 1, text: text.trim().slice(0, 160) });
      });
  }
  return hits;
}
