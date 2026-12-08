import { describe, expect, it } from "vitest";
import { listRepoFiles } from "./repo";

// gitleaks' own built-in config (the one `useDefault = true` extends) skips files by PATH, whatever our .gitleaks.toml says: a secret
// inside any of these is never reported (S-092 R3 follow-up). Images are covered by the sha256 manifest (62e). Every package-lock.json,
// in any folder (the root one and website/package-lock.json), is covered by scripts/scan-lockfile.mjs, which scans all of its committed
// versions, so package-lock.json is deliberately NOT in this list (it may be committed). Every OTHER name below has no scan at all,
// so it must simply not be committed. That includes npm-shrinkwrap.json and yarn.lock: this test only looks at HEAD, and a copy that was
// committed and later deleted stays unscanned in the history (S-092 review notes, M8; the project uses npm only).
// (Patterns copied from gitleaks v8.30.1 config/gitleaks.toml, `[allowlist] paths`.)
export const SCANNER_BLIND_SPOTS: RegExp[] = [
  /(?:^|\/)node_modules(?:\/.*)?$/,
  /(?:^|\/)bower_components(?:\/.*)?$/,
  /(?:^|\/)vendor\/(?:bundle|ruby)(?:\/.*?)?$/,
  /(?:^|\/)vendor\/modules\.txt$/,
  /(?:^|\/)(?:deno\.lock|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock)$/,
  /(?:^|\/)(?:Pipfile|poetry)\.lock$/,
  /(?:^|\/)gradle\.lockfile$/,
  /(?:^|\/)javascript\.json$/,
  /\.(?:eot|[ot]tf|woff2?)$/i,
  /\.(?:docx?|xlsx?|pdf|bin|socket|vsidx|v2|suo|wsuo|dll|pdb|exe|gltf)$/i,
  /\.gem$/,
  /go\.(?:mod|sum|work(?:\.sum)?)$/,
];

describe("62a files the scanner can never see inside are not committed", () => {
  it("no tracked file sits where gitleaks' default config would skip it (images and package-lock.json files are scanned another way)", () => {
    const hidden = listRepoFiles().filter((f) => SCANNER_BLIND_SPOTS.some((re) => re.test(f)));
    expect(hidden).toEqual([]);
  });

  it("break-it: the patterns do catch the paths they are meant to", () => {
    for (const f of ["vendor/ruby/x.rb", "node_modules/x/.env", "a/yarn.lock", "docs/notes.pdf", "fonts/a.woff2", "x/go.sum"]) {
      expect(SCANNER_BLIND_SPOTS.some((re) => re.test(f)), f).toBe(true);
    }
    for (const f of ["package-lock.json", "website/package-lock.json", "src/app/page.tsx", "docs/image-manifest.json", "README.md"]) {
      expect(SCANNER_BLIND_SPOTS.some((re) => re.test(f)), f).toBe(false);
    }
  });
});
