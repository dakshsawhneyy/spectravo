// Copying to the clipboard, and telling the truth about it (S-128 F4).
//
// The old code was `void navigator.clipboard?.writeText(text).catch(() => {}); toast("Copied ...")`: it said "Copied" whether or not
// anything was copied. A browser refuses when the page is not a secure context (a self-hosted install opened over http on the local
// network has no `navigator.clipboard` at all), when the permission is denied, or when the window has no focus. Now the message is chosen
// AFTER the answer: "Copied" only when the write really succeeded; otherwise the text is selected for the person (so Ctrl+C works) and the
// message says plainly that nothing was copied.

export type ClipboardLike = { writeText?: (text: string) => Promise<void> } | undefined | null;
export type CopyResult = { ok: true } | { ok: false; reason: "unavailable" | "refused" };

/** Write `text` to the clipboard. ok:true only when the browser said it was written. */
export async function writeClipboard(text: string, clip: ClipboardLike = typeof navigator === "undefined" ? undefined : navigator.clipboard): Promise<CopyResult> {
  if (!clip || typeof clip.writeText !== "function") return { ok: false, reason: "unavailable" };
  try {
    await clip.writeText(text);
    return { ok: true };
  } catch {
    return { ok: false, reason: "refused" };
  }
}

/**
 * Copy and say what happened. `okMessage` is shown only if the write succeeded. If it did not, `select()` is called to select the text on
 * screen (it returns true when there was a box to select it in) and the message says that nothing was copied, and what to do. To say
 * "no clipboard" in a test, pass `clip: null` (leaving it out means the browser's own).
 */
export async function copyReport(text: string, okMessage: string, select: () => boolean, opts: { clip?: ClipboardLike; selectedHint?: string } = {}): Promise<{ ok: boolean; message: string }> {
  const r = await writeClipboard(text, opts.clip);
  if (r.ok) return { ok: true, message: okMessage };
  const selected = select();
  const why = r.reason === "unavailable" ? "This browser does not allow copying on this page." : "The browser did not allow it.";
  return { ok: false, message: `Not copied. ${why} ${selected ? (opts.selectedHint ?? "The text is selected: press Ctrl+C to copy it.") : "Select the text yourself and press Ctrl+C."}` };
}

/** Same as copyReport, for callers that only want the sentence. */
export async function copyAndSay(text: string, okMessage: string, select: () => boolean, opts: { clip?: ClipboardLike; selectedHint?: string } = {}): Promise<string> {
  return (await copyReport(text, okMessage, select, opts)).message;
}
