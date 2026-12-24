// The banned-claims check (R8). The list is data (banned.json); this only applies it. Used on the page's own sentences, on every hand-written incident
// text, and (through scripts/check-export.mjs) on the words of the built page.

/** @param {{ banned: { id: string, pattern: string, why: string }[] }} file */
export function compileBanned(file) {
  if (!file || !Array.isArray(file.banned) || file.banned.length === 0) throw new Error("banned.json has no phrases: the check would be vacuous");
  return file.banned.map((b) => ({ id: b.id, why: b.why, re: new RegExp(b.pattern, "iu") }));
}

/** @returns {{ id: string, said: string, why: string }[]} */
export function findBanned(text, compiled) {
  const hits = [];
  const flat = String(text).replace(/\s+/g, " ");
  for (const b of compiled) {
    const m = b.re.exec(flat);
    if (m) hits.push({ id: b.id, said: m[0], why: b.why });
  }
  return hits;
}

/** Every string inside a value (an incident entry, for example), so one scan reads all the hand-written words. */
export function stringsIn(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) stringsIn(v, out);
  return out;
}
