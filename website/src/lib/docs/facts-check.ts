// The matching rule for src/lib/docs/app-facts.ts (see the notes there). Pure, so a test can try it on small strings.
export function normalise(s: string): string {
  return s
    .replace(/\\(["'])/g, "$1")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** Is `text` (a sentence the docs quote) in `fileBody`? White space and the file's escapes do not matter; nothing else does. */
export function factFound(fileBody: string, text: string): boolean {
  const want = normalise(text);
  if (want.length === 0) return false;
  return normalise(fileBody).includes(want);
}
