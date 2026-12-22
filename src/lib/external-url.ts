// "It is live: I will paste the link" (design 6b, rev 2: f8; test 42). A person pastes the address of their own post. It is saved and then drawn as a LINK on the
// post page and /week, and put into alerts as the click target, so an unchecked address would be an injection: `javascript:`, a look-alike host
// (`https://www.linkedin.com.evil.example/`), a link with a name and password in it (`https://user:pw@www.linkedin.com/x`), a plain `http:` link.
// Only an address that really is a post of THIS platform is kept; anything else is saved as "no link" and the person is told why. Pure, no database.
//
// The table is per platform and platform-neutral in shape, so X reuses it later (design: `x.com` or `twitter.com`; a status address).
// What a LinkedIn post address looks like (A0 facts F22: https://www.linkedin.com/feed/update/<urn>/; and the /posts/<slug>-activity-<id>-<code> form that
// LinkedIn's own "copy link to post" gives). Anything else on linkedin.com (a profile, a company page, a search) is NOT a post link and is not kept.
export type UrlRule = { hosts: readonly string[]; paths: readonly RegExp[] };

export const POST_LINK_RULES: Record<string, UrlRule> = {
  linkedin: { hosts: ["www.linkedin.com", "linkedin.com"], paths: [/^\/feed\/update\/[^/]+/, /^\/posts\/[^/]+/] },
  x: { hosts: ["x.com", "twitter.com"], paths: [/^\/[A-Za-z0-9_]{1,15}\/status\/\d+/] },
};

const MAX_LENGTH = 2048;

export type LinkCheck = { ok: true; url: string } | { ok: false; reason: "empty" | "not_a_post_link" };

/**
 * `null` / "" / spaces only = the person left the field empty: reason "empty" (nothing to say). Anything else is kept ONLY if it parses with
 * `new URL`, is exactly `https:`, has no name/password and no port, its host is exactly one of the platform's hosts, and its path is a post path.
 * The saved text is the parsed `href` (never the raw input), so what is stored is what was checked.
 */
export function validateExternalUrl(platform: string, raw: unknown): LinkCheck {
  if (typeof raw !== "string") return { ok: false, reason: "empty" };
  const text = raw.trim();
  if (text === "") return { ok: false, reason: "empty" };
  const rule = Object.hasOwn(POST_LINK_RULES, platform) ? POST_LINK_RULES[platform] : undefined;
  if (!rule || text.length > MAX_LENGTH || /[\s\u0000-\u001f\u007f]/.test(text)) return { ok: false, reason: "not_a_post_link" };
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { ok: false, reason: "not_a_post_link" };
  }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.port !== "") return { ok: false, reason: "not_a_post_link" };
  if (!rule.hosts.includes(u.hostname)) return { ok: false, reason: "not_a_post_link" };
  if (!rule.paths.some((re) => re.test(u.pathname))) return { ok: false, reason: "not_a_post_link" };
  return { ok: true, url: u.href };
}
