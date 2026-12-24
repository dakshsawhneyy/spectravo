// The tiny text format the docs pages are written in, so every sentence can be tested as plain data (no HTML needed):
//   `code`                 an inline piece of code, a file name or something to type
//   **words**              bold
//   [words](/docs/x/)      a link inside this site (root-relative, no base path: the page adds it)
//   [words](repo:path)     a link to a file in Spectravo's own repository (main branch)
//   [words](https://...)   a link to another site: it must be on the verified list (src/lib/docs/verified-links.json)
// Nothing else is special. A mark that does not make a whole piece stays plain text.
export type Token =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "link"; text: string; href: string };

const PIECE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g;

export function parseInline(src: string): Token[] {
  const out: Token[] = [];
  let last = 0;
  for (const m of src.matchAll(PIECE)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ kind: "text", text: src.slice(last, at) });
    if (m[1] !== undefined) out.push({ kind: "code", text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: "strong", text: m[2] });
    else out.push({ kind: "link", text: m[3], href: m[4] });
    last = at + m[0].length;
  }
  if (last < src.length) out.push({ kind: "text", text: src.slice(last) });
  return out;
}

/** What a reader sees: the words, with the marks taken away. Used by the jargon and claim checks. */
export function plainText(src: string): string {
  return parseInline(src)
    .map((t) => t.text)
    .join("");
}

/** Every link written in `src`. */
export function linksIn(src: string): string[] {
  return parseInline(src).flatMap((t) => (t.kind === "link" ? [t.href] : []));
}
