// Which links the report card may carry (scope R15). The same rule as the app's own link check (src/lib/external-url.ts: https only, no name or password,
// no port, the platform's exact host, a post path), plus the Bluesky rule that table does not have, plus ONE rule that is stricter on purpose: no query and
// no fragment (a tracking tail on a link would sit in git history for good). A test compares the LinkedIn and X rows with the app's table, so they cannot drift.

/** Same hosts and paths as POST_LINK_RULES in src/lib/external-url.ts (linkedin, x). Bluesky: https://bsky.app/profile/<handle or did>/post/<rkey> (built at src/providers/bluesky.ts postUrl). */
export const LINK_RULES = {
  bluesky: { hosts: ["bsky.app"], paths: [/^\/profile\/(?:[A-Za-z0-9][A-Za-z0-9.-]{0,252}|did:plc:[a-z0-9]{1,64}|did:web:[A-Za-z0-9.-]{1,253})\/post\/[A-Za-z0-9._~-]{1,512}$/] },
  linkedin: { hosts: ["www.linkedin.com", "linkedin.com"], paths: [/^\/feed\/update\/[^/]+/, /^\/posts\/[^/]+/] },
  x: { hosts: ["x.com", "twitter.com"], paths: [/^\/[A-Za-z0-9_]{1,15}\/status\/\d+/] },
};

const MAX_LENGTH = 2048;

/** @returns {{ ok: true, url: string } | { ok: false, reason: string }} */
export function validateLink(platform, raw) {
  if (typeof raw !== "string") return { ok: false, reason: "not_text" };
  const text = raw.trim();
  const rule = Object.hasOwn(LINK_RULES, platform) ? LINK_RULES[platform] : undefined;
  if (!rule || text === "" || text.length > MAX_LENGTH || /[\s\u0000-\u001f\u007f]/.test(text)) return { ok: false, reason: "not_a_post_link" };
  let u;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, reason: "not_a_post_link" };
  }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.port !== "") return { ok: false, reason: "not_a_post_link" };
  if (u.search !== "" || u.hash !== "") return { ok: false, reason: "has_query_or_fragment" };
  if (!rule.hosts.includes(u.hostname)) return { ok: false, reason: "not_a_post_link" };
  if (!rule.paths.some((re) => re.test(u.pathname))) return { ok: false, reason: "not_a_post_link" };
  // the stored text is what was checked (the parsed address), never the raw input
  return { ok: true, url: u.href };
}
