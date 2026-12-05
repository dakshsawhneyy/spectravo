// The composer counts in the BROWSER, the server counts in Node. This bundles the rules the way a browser
// bundle would (esbuild, platform "browser": no Node modules allowed, the ES-module build of twitter-text
// is picked) and checks it gives the same numbers as the Node copy. It would have caught the real
// problem found in S1: twitter-text's ES-module build has no named exports, so a plain named import
// works in Node and vitest but breaks the browser build (see twitter.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PLATFORM_IDS } from "./index";
import { counterState } from "./counter";

type Bundle = { counterState: typeof counterState };

describe("the rules in a browser bundle", () => {
  let dir: string;
  let browser: Bundle;
  let bytes = 0;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "rules-browser-"));
    const outfile = join(dir, "rules.mjs");
    const result = await build({
      entryPoints: [resolve("src/platforms/rules/counter.ts")],
      bundle: true,
      platform: "browser",
      format: "esm",
      minify: true,
      outfile,
      write: true,
      logLevel: "silent",
      metafile: true,
    });
    bytes = Object.values(result.metafile.outputs)[0].bytes;
    browser = (await import(pathToFileURL(outfile).href)) as Bundle;
  }, 60_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const samples = [
    "hello",
    "Shipped v2 🎉\r\nsecond line",
    "👨‍👩‍👧‍👦 family",
    "cafe\u0301 and caf\u00e9",
    "日本語のテキスト",
    "see https://example.com/a/very/long/path?x=1 and spectravo.dev",
    "#one #two #three https://a.example/1 https://a.example/2 https://a.example/3 https://a.example/4 https://a.example/5 https://a.example/6",
    "@me (beta) [x] *y* _z_ ~w~ a\b | { } < > #",
    "a".repeat(301),
    "",
  ];

  it("builds for the browser without any Node module, in a sensible size", () => {
    expect(bytes).toBeGreaterThan(10_000);
    expect(bytes).toBeLessThan(300_000);
  });

  it.each(samples.map((s) => [JSON.stringify(s).slice(0, 40), s] as const))("same numbers in the browser bundle and in Node: %s", (_name, text) => {
    for (const id of PLATFORM_IDS) expect(browser.counterState(id, text), id).toEqual(counterState(id, text));
  });
});
