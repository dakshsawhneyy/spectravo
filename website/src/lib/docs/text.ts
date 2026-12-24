// Every string a visitor can read on a docs page, in one list, so tests and checks look at exactly what the page shows.
import { quoted } from "./app-facts";
import type { Block, DocPage } from "./types";

export function blockStrings(b: Block): string[] {
  switch (b.t) {
    case "p":
      return [b.text];
    case "h2":
      return [b.text];
    case "steps":
    case "list":
      return b.items;
    case "code":
      return [...(b.caption ? [b.caption] : []), ...b.lines];
    case "note":
      return [b.title, b.text];
    case "table":
      return [...b.head, ...b.rows.flat()];
    case "app":
      return [b.caption, quoted(b.fact, b.fill)];
  }
}

export function pageStrings(p: { h1?: string; lead: string; blocks: Block[] }): string[] {
  return [...(p.h1 ? [p.h1] : []), p.lead, ...p.blocks.flatMap(blockStrings)];
}

export const docStrings = (p: DocPage): string[] => pageStrings(p);
