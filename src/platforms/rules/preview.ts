// Preview pieces (M4 slice S4a; work/builder/m4-design.md section 5).
//
// The preview card shows text AS TEXT. This file only says which stretches of the text are a link or a #tag so the
// card can colour them; it returns plain strings and never any markup. The screen puts each piece in a <span> as a
// React text child, so "<script>" in a post is shown as the characters "<script>" and nothing else.
//
// What gets coloured (approximate, like the whole preview; no link cards in v1, Spectravo fetches no pages):
//   X, Threads  links and #tags      LinkedIn  links only      Bluesky  nothing yet (links stay plain text on
//   Bluesky until facets exist, slice S4b, and the preview must not look better than what is actually sent).
import { extractHashtagsWithIndices, extractUrlsWithIndices } from "./twitter";
import { prepareText, type PlatformId } from "./common";

export type PreviewPiece = { text: string; kind: "text" | "link" | "tag" };

/** Past this the pieces are not computed (one plain piece): the same size the composer saves at most. */
export const PREVIEW_MAX_CHARS = 20_000;

type Range = { start: number; end: number; kind: "link" | "tag" };

export function previewPieces(platform: PlatformId, text: string): PreviewPiece[] {
  const prepared = prepareText(text);
  if (!prepared) return [];
  if (platform === "bluesky" || prepared.length > PREVIEW_MAX_CHARS) return [{ text: prepared, kind: "text" }];

  const found: Range[] = [];
  for (const u of extractUrlsWithIndices(prepared)) found.push({ start: u.indices[0], end: u.indices[1], kind: "link" });
  if (platform === "x" || platform === "threads") {
    for (const h of extractHashtagsWithIndices(prepared)) found.push({ start: h.indices[0], end: h.indices[1], kind: "tag" });
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);

  const pieces: PreviewPiece[] = [];
  let at = 0;
  for (const r of found) {
    if (r.start < at || r.end > prepared.length || r.end <= r.start) continue; // overlapping or nonsense: skip, never throw
    if (r.start > at) pieces.push({ text: prepared.slice(at, r.start), kind: "text" });
    pieces.push({ text: prepared.slice(r.start, r.end), kind: r.kind });
    at = r.end;
  }
  if (at < prepared.length) pieces.push({ text: prepared.slice(at), kind: "text" });
  return pieces;
}

/** The links twitter-text finds in the text as it would be posted (a bare domain counts). Used for the notes under a preview. */
export function linksIn(text: string): string[] {
  const prepared = prepareText(text);
  if (!prepared || prepared.length > PREVIEW_MAX_CHARS) return [];
  return extractUrlsWithIndices(prepared).map((u) => u.url);
}
