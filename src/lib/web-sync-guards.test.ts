// S-217 (Skeptic S-211 L1 + L2): two guards for the website <-> app word sharing that S-210 introduced.
//
// L2: the app's status door (`@/lib/status`) must hand the pure words the REAL scrub(), which also blanks the CONFIGURED secrets (ntfy topic/token,
// Discord URL), not only `scrubShapes` (token SHAPES). The pure half cannot see configuration, so only a test that sets the environment and goes
// through the app door can tell the two apart (Skeptic mutant D3: status.ts passing scrubShapes survived the whole suite).
//
// L1: the website imports pure modules from ../src. pages.yml rebuilds the site when those folders change; a folder the site reaches that is not in
// its `paths:` list would leave the live site with old words.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeVariant, type VariantView } from "@/lib/status";

// Test values only, shaped like nothing a scanner knows: a made-up ntfy topic/token and a made-up https "webhook" with no Discord path shape.
const TOPIC = "mytopic123";
const NTFY_TOKEN_VALUE = "tkx_" + "notarealtoken99";
const HOOK = "https://hooks.example.test/spectravo-private-path-77";
const LEAKY = `could not reach it (topic ${TOPIC}, hook ${HOOK}, key ${NTFY_TOKEN_VALUE}) please retry`;

function configure() {
  vi.stubEnv("NTFY_TOPIC", TOPIC);
  vi.stubEnv("NTFY_TOKEN", NTFY_TOKEN_VALUE);
  vi.stubEnv("DISCORD_WEBHOOK_URL", HOOK);
}

afterEach(() => vi.unstubAllEnvs());

describe("S-217 L2: the app door of the status words hides CONFIGURED secrets", () => {
  const now = new Date("2026-12-04T10:00:00Z");
  const views: Array<[string, VariantView]> = [
    ["failed", { status: "failed", externalUrl: null, attempt: { status: "failed", errorMessage: LEAKY }, platform: "bluesky" }],
    ["failed after an earlier look by a person", { status: "failed", externalUrl: null, attempt: { status: "failed", errorMessage: LEAKY }, platform: "linkedin", anyLookNotSeen: true }],
    [
      "retrying",
      {
        status: "scheduled", externalUrl: null, attempt: { status: "failed", errorMessage: LEAKY }, platform: "bluesky",
        retryAt: new Date("2026-12-04T10:05:00Z"), scheduledAt: new Date("2026-12-04T09:55:00Z"), scheduledTimezone: "UTC", attemptCount: 1, now,
      },
    ],
    ["unknown on a platform nobody can look up (human-only)", { status: "publishing", externalUrl: null, attempt: { status: "unknown", errorMessage: LEAKY }, platform: "linkedin" }],
  ];

  for (const [name, view] of views) {
    it(`${name}: the topic, the token and the Discord URL are [hidden]`, () => {
      configure();
      const shown = describeVariant(view);
      expect(shown.detail).toContain("[hidden]");
      for (const secret of [TOPIC, NTFY_TOKEN_VALUE, HOOK, "spectravo-private-path-77"]) expect(shown.detail, secret).not.toContain(secret);
    });
  }

  it("control: with nothing configured the same text is shown as it is (so the test above really depends on the configuration)", () => {
    vi.unstubAllEnvs();
    vi.stubEnv("NTFY_TOPIC", "");
    vi.stubEnv("NTFY_TOKEN", "");
    vi.stubEnv("DISCORD_WEBHOOK_URL", "");
    const [, failed] = views[0];
    expect(describeVariant(failed).detail).toContain(TOPIC);
  });
});

describe("S-217 L1: pages.yml rebuilds the site when a folder it imports words from changes", () => {
  const ROOT = fileURLToPath(new URL("../..", import.meta.url));
  const SRC = path.join(ROOT, "src");

  /** The `paths:` entries of the push trigger. */
  function pagesPaths(yml: string): string[] {
    const lines = yml.split(/\r?\n/);
    const start = lines.findIndex((l) => /^\s+paths:\s*$/.test(l));
    expect(start, "pages.yml has a push `paths:` list").toBeGreaterThan(-1);
    const out: string[] = [];
    for (const l of lines.slice(start + 1)) {
      const m = /^\s+-\s+"([^"]+)"\s*$/.exec(l);
      if (!m) {
        if (/^\s*#/.test(l)) continue;
        break;
      }
      out.push(m[1]);
    }
    return out;
  }

  /** Top-level folders of src/ reached from the app files the website imports (`@/lib/...` in website/src and, from there, every import). */
  function foldersReached(): string[] {
    const entries = new Set<string>();
    const walkSite = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walkSite(p);
        else if (/\.tsx?$/.test(e.name)) {
          for (const m of readFileSync(p, "utf8").matchAll(/from\s+["']@\/([^"']+)["']/g)) {
            const file = resolveSrc(m[1]);
            if (file) entries.add(file);
          }
        }
      }
    };
    const resolveSrc = (rel: string): string | null => {
      for (const cand of [`${rel}.ts`, `${rel}.tsx`, `${rel}/index.ts`]) if (existsSync(path.join(SRC, cand))) return cand;
      return null;
    };
    walkSite(path.join(ROOT, "website", "src"));
    const seen = new Set<string>();
    const queue = [...entries];
    while (queue.length) {
      const file = queue.pop() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const m of readFileSync(path.join(SRC, file), "utf8").matchAll(/from\s+["']([^"']+)["']/g)) {
        const spec = m[1];
        const rel = spec.startsWith("@/") ? spec.slice(2) : spec.startsWith(".") ? path.posix.join(path.posix.dirname(file), spec) : null;
        const next = rel === null ? null : resolveSrc(rel);
        if (next) queue.push(next);
      }
    }
    return [...new Set([...seen].map((f) => f.split("/")[0]))].sort();
  }

  it("every src/ folder the website reaches is in the push `paths:` list", () => {
    const paths = pagesPaths(readFileSync(path.join(ROOT, ".github", "workflows", "pages.yml"), "utf8"));
    const folders = foldersReached();
    // the walk really found the folders the site is known to use (a walker that found nothing would pass the loop below)
    expect(folders).toEqual(expect.arrayContaining(["lib", "platforms", "providers"]));
    for (const f of folders) expect(paths, `src/${f}/** is reached by the website but does not trigger a rebuild`).toContain(`src/${f}/**`);
  });
});
