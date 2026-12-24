// npm run check:sources   (OPT-IN: needs the internet; never part of `npm test`, the build or CI)
// Opens every address in src/lib/tools/verified-sources.json (the tool pages' limits) and src/lib/docs/verified-links.json (the docs pages' links)
// and checks it still answers 200 and still contains the phrases the pages rely on. Run it before changing a rule or its date, and whenever the
// rules are re-read. Exits 1 on any problem.
//   node scripts/check-sources.mjs             check all
//   node scripts/check-sources.mjs --list      only print the lists (no network)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => JSON.parse(fs.readFileSync(path.join(here, "..", "src", "lib", ...p), "utf8")).sources;
const sources = [...read("tools", "verified-sources.json"), ...read("docs", "verified-links.json")];
const tidy = (html) => html.replace(/<[^>]*>/g, " ").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\\"/g, '"').replace(/\s+/g, " ");

if (process.argv.includes("--list")) {
  for (const s of sources) console.log(`${s.checkedOn}  ${s.url}\n            ${s.says}`);
  process.exit(0);
}

/** fetch with up to 4 tries when the connection itself fails (a reset is not a dead page: docs.docker.com resets some first attempts). A real answer, whatever its status, is returned at once. */
async function get(target) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      return await fetch(target, { redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (spectravo source check)" }, signal: AbortSignal.timeout(45_000) });
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw last;
}

let bad = 0;
for (const s of sources) {
  const target = s.fetchUrl ?? s.url;
  try {
    const res = await get(target);
    const body = await res.text();
    const flat = tidy(body);
    const missing = s.mustContain.filter((p) => !body.includes(p) && !flat.includes(p));
    if (res.status !== 200) {
      bad++;
      console.error(`FAIL ${res.status}  ${target}`);
    } else if (missing.length) {
      bad++;
      console.error(`FAIL 200 but the page no longer says: ${missing.map((m) => JSON.stringify(m)).join(", ")}  (${target})`);
    } else {
      console.log(`ok   200  ${s.url}  (checked on ${s.checkedOn})`);
    }
  } catch (e) {
    bad++;
    console.error(`FAIL ${target}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
if (bad) {
  console.error(`\n${bad} source(s) need a person: open them, read the sentence, fix the page and the list, set checkedOn to today.`);
  process.exit(1);
}
console.log("check:sources OK");
