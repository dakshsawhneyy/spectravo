// Scrubbing of recorded provider responses (design 17.1, tests 62c and 62d).
//
// Why this exists: the repository is public. A fixture recorded from a REAL X or LinkedIn account would publish that
// account's id, handle, name and posts (and, if a token ever slipped in, the token). So recording works by ALLOWLIST:
//   * only keys on a list survive; every other key is dropped (a new field the platform adds tomorrow is dropped, not leaked);
//   * the value of an id / handle / name / email / URL / timestamp key is replaced by a fixed fake;
//   * free text (an X tweet's `text`, a LinkedIn `commentary`) is replaced by a fixed sentence, mentions are dropped;
//   * headers: only the names on HEADER_ALLOWLIST are kept, with their values replaced by "x" except for plain numbers/types.
// `assertScrubbed` is the second line: it is run over every file under src/providers/fixtures/** and fails if anything
// that looks real is left. It does not trust the scrubber; it re-checks the result.
//
// Nothing here ever prints a value it finds: error messages name the path of the problem, never its content.

/** The fixed fake values. A fixture may only contain these in an identity-shaped field. */
export const FAKE = {
  numericIds: ["100000000000000001", "100000000000000002", "100000000000000003", "100000000000000004"],
  handle: "@test_user",
  username: "test_user",
  name: "Test User",
  email: "test@example.com",
  url: "https://example.com/test",
  postUrl: "https://x.com/test_user/status/100000000000000002",
  urn: "urn:li:person:TESTPERSON01",
  text: "Test post text",
  timestamp: "2026-01-01T00:00:00.000Z",
} as const;

const FAKE_STRINGS = new Set<string>([
  FAKE.handle,
  FAKE.username,
  FAKE.name,
  FAKE.email,
  FAKE.url,
  FAKE.postUrl,
  FAKE.urn,
  FAKE.text,
  FAKE.timestamp,
  ...FAKE.numericIds,
]);

/** `1` followed by at least eleven zeros and up to three more digits: 100000000000000001 and friends. */
const FAKE_NUMERIC_ID = /^10{11,}\d{0,3}$/;
const FAKE_URN = /^urn:li:[A-Za-z]+:TEST[A-Z0-9]*$/;
const FAKE_URL_HOSTS = new Set(["example.com", "www.example.com", "x.com"]);

export type KeyRole = "id" | "handle" | "name" | "email" | "url" | "text" | "time" | "token" | "mentions" | "other";

/** What a field NAME says about its value. Order matters: the first match wins. */
export function roleOfKey(key: string): KeyRole {
  const k = key.toLowerCase();
  if (/(^|_)(access_?token|refresh_?token|id_?token|token|secret|client_?secret|authorization|bearer|api_?key|password|verifier)$/.test(k)) return "token";
  if (/^(entities|mentions|annotations)$/.test(k)) return "mentions";
  if (/(^|_)(text|commentary|message|caption|description|bio|note_tweet|full_text)$/.test(k)) return "text";
  if (/(^|_)(email|mail)$/.test(k)) return "email";
  if (/(^|_)(url|uri|link|href|permalink|expanded_url|display_url|profile_image_url)$/.test(k)) return "url";
  if (/(^|_)(created_at|updated_at|expires_at|date|time|timestamp|published_at|last_modified_at)$/.test(k) || /(^|_)(created|modified)_?(at|time)?$/.test(k)) return "time";
  if (/(^|_)(screen_name|username|handle|vanity_name)$/.test(k)) return "handle";
  if (/(^|_)(name|display_name|given_name|family_name|localized_.*name|first_name|last_name|full_name)$/.test(k)) return "name";
  if (/(^|_)(id|id_str|ids|sub|urn|author|owner|actor|person|user_id|author_id|conversation_id|in_reply_to_user_id|restli_id|x_restli_id)$/.test(k)) return "id";
  return "other";
}

// ---- token-shaped strings (never allowed anywhere, whatever the key) -------------------------------------
const TOKEN_SHAPES: { name: string; re: RegExp }[] = [
  { name: "Bearer value", re: /\bBearer\s+\S{8,}/i },
  { name: "JWT", re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/ },
  { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { name: "email address", re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { name: "long opaque string", re: /(?<![A-Za-z0-9])[A-Za-z0-9_\-+/]{40,}={0,2}(?![A-Za-z0-9])/ },
  { name: "LinkedIn token prefix", re: /\bAQ[A-Za-z0-9_-]{30,}/ },
];

function pathOf(trail: string[]): string {
  return trail.length ? trail.join(".") : "(root)";
}

export interface ScrubProblem {
  path: string;
  problem: string;
}

/** Walk a parsed JSON value and report everything that is not a fixed fake or a harmless structural value. Never returns values. */
export function findUnscrubbed(value: unknown, trail: string[] = [], key = ""): ScrubProblem[] {
  const problems: ScrubProblem[] = [];
  const here = pathOf(trail);

  if (Array.isArray(value)) {
    if (roleOfKey(key) === "mentions" && value.length > 0) problems.push({ path: here, problem: "mentions/entities must be empty" });
    value.forEach((v, i) => problems.push(...findUnscrubbed(v, [...trail, String(i)], key)));
    return problems;
  }
  if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (roleOfKey(k) === "mentions" && v !== null && typeof v === "object" && Object.keys(v as object).length > 0 && !Array.isArray(v)) {
        // `entities: {mentions: [...], urls: [...]}`: an `entities` object must be empty, everything else is checked below
        const inner = v as Record<string, unknown>;
        for (const [ik, iv] of Object.entries(inner)) {
          if (Array.isArray(iv) ? iv.length > 0 : iv != null) problems.push({ path: pathOf([...trail, k, ik]), problem: "entities/mentions must be empty" });
        }
        continue;
      }
      problems.push(...findUnscrubbed(v, [...trail, k], k));
    }
    return problems;
  }

  // ---- a leaf ----
  if (typeof value === "boolean" || value === null || value === undefined) return problems;
  const text = String(value);
  const role = roleOfKey(key);

  for (const shape of TOKEN_SHAPES) {
    // the fixed fakes contain an email and a URL on purpose, so they are checked before the shape rules
    if (FAKE_STRINGS.has(text)) break;
    if (shape.re.test(text)) problems.push({ path: here, problem: `looks like a ${shape.name}` });
  }
  if (!FAKE_STRINGS.has(text)) {
    for (const m of text.matchAll(/(?<![A-Za-z0-9_])@([A-Za-z0-9_]{2,})/g)) {
      if (m[0] !== FAKE.handle) {
        problems.push({ path: here, problem: "contains an @handle that is not the fixed fake" });
        break;
      }
    }
    if (/\d{11,}/.test(text.replace(/10{11,}\d{0,3}/g, "")) && role !== "time") {
      problems.push({ path: here, problem: "contains a long number that is not a fixed fake id" });
    }
  }
  if (role === "token") {
    if (text !== "REDACTED" && text !== "") problems.push({ path: here, problem: "token/secret field must be empty or REDACTED" });
    return problems;
  }

  switch (role) {
    case "id":
      if (!(FAKE_STRINGS.has(text) || FAKE_NUMERIC_ID.test(text) || FAKE_URN.test(text))) problems.push({ path: here, problem: "id is not one of the fixed fake ids" });
      break;
    case "handle":
      if (!FAKE_STRINGS.has(text)) problems.push({ path: here, problem: "handle/username is not the fixed fake" });
      break;
    case "name":
      if (!FAKE_STRINGS.has(text)) problems.push({ path: here, problem: "name is not the fixed fake" });
      break;
    case "email":
      if (!FAKE_STRINGS.has(text)) problems.push({ path: here, problem: "email is not the fixed fake" });
      break;
    case "text":
      if (!FAKE_STRINGS.has(text)) problems.push({ path: here, problem: "free text is not the fixed fake sentence" });
      break;
    case "time":
      if (!FAKE_STRINGS.has(text)) problems.push({ path: here, problem: "timestamp is not the fixed fake" });
      break;
    case "url": {
      let ok = FAKE_STRINGS.has(text);
      if (!ok) {
        try {
          const u = new URL(text);
          ok = FAKE_URL_HOSTS.has(u.hostname) && !/\d{12,}/.test(u.pathname.replace(/100000000000000\d\d/g, "")) && !u.search;
        } catch {
          ok = false;
        }
      }
      if (!ok) problems.push({ path: here, problem: "URL is not on the fake host list" });
      break;
    }
    case "mentions":
      problems.push({ path: here, problem: "mentions/entities must be empty" });
      break;
    default:
      // A value in an unknown field: a long run of digits is an id in disguise.
      if (typeof value === "number" && Math.abs(value) >= 1e11 && !FAKE_NUMERIC_ID.test(text)) {
        problems.push({ path: here, problem: "a long number that is not a fixed fake id" });
      }
  }
  return problems;
}

/** Throws (with paths only, never values) if the parsed fixture still holds anything real-looking. */
export function assertScrubbed(parsedFixture: unknown, label = "fixture"): void {
  const problems = findUnscrubbed(parsedFixture);
  if (problems.length > 0) {
    const lines = problems.slice(0, 20).map((p) => `  - ${p.path}: ${p.problem}`);
    throw new Error(`${label} is not scrubbed (${problems.length} problem${problems.length === 1 ? "" : "s"}):\n${lines.join("\n")}`);
  }
}

// ---- the scrubber (used by the recorder) -----------------------------------------------------------------

/** Header names that may appear in a fixture. Everything else (authorization, set-cookie, x-user-id ...) is dropped. */
export const HEADER_ALLOWLIST = new Set(["content-type", "content-length", "retry-after", "x-rate-limit-limit", "x-rate-limit-remaining", "x-rate-limit-reset", "x-restli-protocol-version", "linkedin-version", "x-restli-id"]);

export interface ScrubOptions {
  /** Keys (lower case) that may keep a harmless STRUCTURAL value verbatim, e.g. "status", "type", "title", "detail". */
  keepKeys?: string[];
}

const DEFAULT_KEEP = ["status", "type", "title", "detail", "code", "reason", "error", "error_description", "message_type", "kind", "result", "ok", "count", "result_count", "visibility", "lifecycleState", "lifecyclestate"];

/**
 * Turn a raw (parsed) response into a fixture. Allowlist: keys that are not on the list are DROPPED.
 * The same real id maps to the same fake id inside one call, so relations in the response still make sense.
 */
export function scrubResponse(raw: unknown, options: ScrubOptions = {}): unknown {
  const keep = new Set([...DEFAULT_KEEP, ...(options.keepKeys ?? [])].map((k) => k.toLowerCase()));
  const idMap = new Map<string, string>();
  const fakeId = (real: string) => {
    let f = idMap.get(real);
    if (!f) {
      f = FAKE.numericIds[Math.min(idMap.size, FAKE.numericIds.length - 1)];
      idMap.set(real, f);
    }
    return f;
  };

  const walk = (value: unknown, key: string): unknown => {
    if (Array.isArray(value)) {
      if (roleOfKey(key) === "mentions") return [];
      return value.map((v) => walk(v, key));
    }
    if (value !== null && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        const role = roleOfKey(k);
        if (role === "mentions") continue; // dropped altogether
        const known = role !== "other" || keep.has(k.toLowerCase()) || (v !== null && typeof v === "object");
        if (!known) continue; // allowlist: an unlisted leaf key is dropped
        out[k] = walk(v, k);
      }
      return out;
    }
    if (typeof value === "boolean" || value === null || value === undefined) return value;
    const text = String(value);
    switch (roleOfKey(key)) {
      case "token":
        return "REDACTED";
      case "id":
        return /^urn:li:/.test(text) ? FAKE.urn : fakeId(text);
      case "handle":
        return key.toLowerCase().includes("username") ? FAKE.username : FAKE.handle;
      case "name":
        return FAKE.name;
      case "email":
        return FAKE.email;
      case "text":
        return FAKE.text;
      case "time":
        return FAKE.timestamp;
      case "url":
        return /\/status\//.test(text) ? FAKE.postUrl : FAKE.url;
      default: {
        // a kept structural value: it must be short and carry no handle, no long number and no token shape,
        // otherwise it is replaced (a platform's `detail` sentence can name a user or a post id)
        const risky = text.length > 80 || /(?<![A-Za-z0-9_])@\w/.test(text) || /\d{9,}/.test(text) || TOKEN_SHAPES.some((s) => s.re.test(text));
        return risky ? "REDACTED" : value;
      }
    }
  };
  return walk(raw, "");
}

/** Keep only allowlisted header names. Values of the rate-limit headers are numbers; everything else is replaced. */
export function scrubHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const n = name.toLowerCase();
    if (!HEADER_ALLOWLIST.has(n)) continue;
    if (n === "x-restli-id") {
      // A0 (LA-01): the id of a created post. Real ids are replaced by a fixed fake, keeping only the TYPE (share / ugcPost) the person's code reads.
      out[n] = /^urn:li:ugcPost:/.test(value) ? "urn:li:ugcPost:TESTSHARE02" : "urn:li:share:TESTSHARE01";
      continue;
    }
    out[n] = /^\d+$/.test(value) || n === "content-type" || n === "linkedin-version" || n === "x-restli-protocol-version" ? value : "x";
  }
  return out;
}
