// npm run check:sources   (OPT-IN: needs the internet; never part of `npm test`, the build or CI)
// Opens every address in src/lib/tools/verified-sources.json and checks it still answers 200 and still contains the phrases the tool pages rely on.
// Run it before changing a rule or its date, and whenever the rules are re-read. Exits 1 on any problem.
//   node scripts/check-sources.mjs             check all
//   node scripts/check-sources.mjs --list      only print the list (no network)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const { sources } = JSON.parse(fs.readFileSync(path.join(here, "..", "src", "lib", "tools", "verified-sources.json"), "utf8"));
const tidy = (html) => html.replace(/<[^>]*>/g, " ").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/\\"/g, '"').replace(/\s+/g, " ");

if (process.argv.includes("--list")) {
  for (const s of sources) console.log(`${s.checkedOn}  ${s.url}\n            ${s.says}`);
  process.exit(0);
}

let bad = 0;
for (const s of sources) {
  const target = s.fetchUrl ?? s.url;
  try {
    const res = await fetch(target, { redirect: "follow", headers: { "user-agent": "Mozilla/5.0 (spectravo source check)" }, signal: AbortSignal.timeout(45_000) });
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
      console.log(`ok   200  ${s.url}  (checked by hand on ${s.checkedOn})`);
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
