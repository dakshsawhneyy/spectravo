import { describe, expect, it } from "vitest";
import { listRepoFiles } from "./repo";

// gitleaks' own built-in config (the one `useDefault = true` extends) skips files by PATH, whatever our .gitleaks.toml says: a secret
// inside any of these is never reported (S-092 R3 follow-up). Images are covered by the sha256 manifest (62e), package-lock.json by
// scripts/scan-lockfile.mjs. Everything else below must simply not be committed, or it would be a hole in the scan.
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
  it("no tracked file sits where gitleaks' default config would skip it (other than images and package-lock.json)", () => {
    const hidden = listRepoFiles().filter((f) => SCANNER_BLIND_SPOTS.some((re) => re.test(f)));
    expect(hidden).toEqual([]);
  });

  it("break-it: the patterns do catch the paths they are meant to", () => {
    for (const f of ["vendor/ruby/x.rb", "node_modules/x/.env", "a/yarn.lock", "docs/notes.pdf", "fonts/a.woff2", "x/go.sum"]) {
      expect(SCANNER_BLIND_SPOTS.some((re) => re.test(f)), f).toBe(true);
    }
    for (const f of ["package-lock.json", "src/app/page.tsx", "docs/image-manifest.json", "README.md"]) {
      expect(SCANNER_BLIND_SPOTS.some((re) => re.test(f)), f).toBe(false);
    }
  });
});
