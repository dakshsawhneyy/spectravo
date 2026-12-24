// Host allow-list (S-184 item 2): the app answers only to the addresses it is meant to be reached at.
//
// Why: Spectravo is a local-first app. A web page on evil.example can have a DNS name that first points at the attacker and, a second
// later, at 127.0.0.1 ("DNS rebinding"). The browser then lets that page's scripts talk to YOUR Spectravo as if it were the page's own
// site (same origin: same host name and port), so the cookie, the CSRF check (it compares Origin with Host: both say evil.example) and
// SameSite all see nothing wrong. The one thing that always gives it away is the Host header: it still says evil.example. A script
// cannot change it (it is a forbidden header name in browsers). So: refuse every request whose Host is not one of ours.
//
// The accepted forms, exactly (docs/security.md, "Host allow-list" repeats this list; csrf tests pin each row):
//   1. The host of APP_BASE_URL, with its port: `app.example.com` for https://app.example.com (the port may also be written out: :443),
//      `localhost:3000` for http://localhost:3000. Name and port both must match.
//   2. `localhost`, `127.0.0.1` and `[::1]` WITH an explicit port that is one of: the port the server really listens on (Next.js writes it
//      to PORT when it starts; the Docker image sets PORT=3000), SPECTRAVO_PORT (the host port of the compose file, `.env`), or the
//      port in APP_BASE_URL. This is what an SSH tunnel (`ssh -L 3000:127.0.0.1:3000 you@server`) and `docker compose` on your own
//      machine use. If none of those variables is set the port is 3000.
//   3. Behind a reverse proxy you control (TRUSTED_PROXY_HOPS=1 or more): when the Host is not one of the above (nginx's default is to
//      pass its own upstream name), the LAST entry of X-Forwarded-Host, the one your proxy wrote, if it is form 1. Without
//      TRUSTED_PROXY_HOPS the header is ignored: a page doing the rebinding can set X-Forwarded-Host itself (it is not a forbidden header).
// Everything else is refused: other names, other ports, a trailing dot (`localhost.`), a user name in front (`a@localhost:3000`), a
// list (`a, b`), non-ASCII names (write the punycode form), an empty or missing Host, a port with a leading zero.
//
// Matching is on the whole name, lower-cased, never "ends with" / "contains". Nothing from the request is ever echoed in the answer.
// An unset or broken APP_BASE_URL adds nothing and never widens the list: the person can still use form 2, so a typo in .env can not
// lock the owner out of a local install (the refusal page says so).

type HeaderBag = { get(name: string): string | null };
type Env = Record<string, string | undefined>;

export type ParsedHost = { name: string; port: string | null };

const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DEFAULT_PORT = "3000";

/** `Name[:port]`, lower-cased. Null for anything that is not exactly that (user info, a trailing dot, a list, spaces, non-ASCII, `:`, `:0`...). */
export function parseHostHeader(raw: string | null | undefined): ParsedHost | null {
  if (raw === null || raw === undefined) return null;
  const m = /^(\[[0-9a-f:]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::([1-9][0-9]{0,4}))?$/.exec(raw.trim().toLowerCase());
  if (!m) return null;
  if (m[2] !== undefined && Number(m[2]) > 65535) return null;
  return { name: m[1], port: m[2] ?? null };
}

/**
 * APP_BASE_URL as the one host the app is served at: name plus the port it implies (443 for https, 80 for http), and `explicitPort`: the port the
 * URL actually WRITES (null when it leaves the default out). Null overall when unset or not an http(s) URL.
 */
export function configuredHost(appBaseUrl: string | undefined): { name: string; port: string; explicitPort: string | null; scheme: "http:" | "https:" } | null {
  if (!appBaseUrl) return null;
  try {
    const u = new URL(appBaseUrl.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const parsed = parseHostHeader(u.host);
    if (!parsed) return null;
    return { name: parsed.name, port: parsed.port ?? (u.protocol === "https:" ? "443" : "80"), explicitPort: parsed.port, scheme: u.protocol };
  } catch {
    return null;
  }
}

const portOf = (v: string | undefined): string | null => {
  const t = v?.trim();
  return t && /^[1-9][0-9]{0,4}$/.test(t) && Number(t) <= 65535 ? t : null;
};

/** The ports on which localhost / 127.0.0.1 / [::1] are accepted (form 2). Never empty. */
export function loopbackPorts(env: Env): string[] {
  const ports = new Set<string>();
  ports.add(portOf(env.PORT) ?? DEFAULT_PORT);
  const spectravo = portOf(env.SPECTRAVO_PORT);
  if (spectravo) ports.add(spectravo);
  const cfg = configuredHost(env.APP_BASE_URL);
  // Only a port the URL WRITES (http://localhost:8080). An https URL's implied 443 (or http's 80) is the public address's port, not a local one:
  // `localhost:443` is not a way in, and no page should send anybody to http://localhost:443 (S-185 F5).
  if (cfg?.explicitPort) ports.add(cfg.explicitPort);
  return [...ports].sort();
}

/** Same rule as login-limit.ts#trustedProxyHops (copied: that file reaches the database, and this one runs in front of every request). A test pins that both agree. */
export function proxyHops(env: Env): number {
  const n = Number(env.TRUSTED_PROXY_HOPS ?? "0");
  return Number.isInteger(n) && n >= 0 && n <= 5 ? n : 0;
}

function matchesConfigured(h: ParsedHost, cfg: NonNullable<ReturnType<typeof configuredHost>>): boolean {
  return h.name === cfg.name && (h.port ?? (cfg.scheme === "https:" ? "443" : "80")) === cfg.port;
}

/**
 * A Host that names a MACHINE the proxy talks to, not a public site: one word that starts with a letter (`web`, `spectravo-web`, `localhost`), an IPv4
 * address (`172.18.0.2`, `127.0.0.1`) or an IPv6 literal. A page on the internet cannot have such a Host: its own name is a dotted domain it registered,
 * and a browser writes that name into Host, which the page cannot change. A numeric word without dots (`2130706433`) is not an upstream name.
 */
export function looksLikeUpstreamName(name: string): boolean {
  return /^[a-z][a-z0-9-]*$/.test(name) || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(name) || /^\[[0-9a-f:]+\]$/.test(name);
}

const forwardedForCount = (headers: HeaderBag): number => (headers.get("x-forwarded-for") ?? "").split(",").filter((s) => s.trim() !== "").length;

export function isAllowedHost(headers: HeaderBag, env: Env): boolean {
  const cfg = configuredHost(env.APP_BASE_URL);
  const host = parseHostHeader(headers.get("host"));
  if (host) {
    if (cfg && matchesConfigured(host, cfg)) return true; // form 1
    if (host.port !== null && LOOPBACK_NAMES.has(host.name) && loopbackPorts(env).includes(host.port)) return true; // form 2
  }
  // form 3: only when the operator said a proxy of theirs is in front, only for the configured host, and (S-185 F6) only for a request that LOOKS as if it
  // came through that proxy: the same test as for X-Forwarded-For (login-limit.ts: at least as many entries as hops), and a Host that is the proxy's own
  // upstream name for us. The app cannot see who opened the connection, so this is not proof; it is what a rebinding page cannot fake (it cannot choose
  // its Host). The port must still be reachable only through the proxy (docs/security.md).
  const hops = proxyHops(env);
  if (cfg && hops >= 1 && host && looksLikeUpstreamName(host.name) && forwardedForCount(headers) >= hops) {
    const entries = (headers.get("x-forwarded-host") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const last = parseHostHeader(entries.at(-1));
    if (last && matchesConfigured(last, cfg)) return true;
  }
  return false;
}

/**
 * The plain page the person sees. It names the setting and, when it can know it, the local address (nothing secret), never anything the request sent.
 * It offers a port only when the app KNOWS that port is published: SPECTRAVO_PORT is the host port (the compose file hands it to the web container).
 * PORT is only the port inside the container (3000 in the image), which `docker compose` may not publish at all (S-185 F1); so without
 * SPECTRAVO_PORT no number is given. APP_BASE_URL's own port is already "the address in APP_BASE_URL" and is never turned into a local address
 * (an https URL implies 443, which nobody opens as http://localhost:443, S-185 F5).
 */
export function hostRefusedText(env: Env): string {
  const published = portOf(env.SPECTRAVO_PORT);
  const local = published
    ? `on this machine at http://localhost:${published} or http://127.0.0.1:${published}`
    : "on this machine at localhost or 127.0.0.1, on the port you opened Spectravo on (SPECTRAVO_PORT in your .env file, 3000 unless you changed it)";
  return [
    "Spectravo does not answer to this address.",
    "",
    `Open it at the address in APP_BASE_URL (in your .env file), or ${local}.`,
    "If you are using an SSH tunnel, point it at that port. Behind your own reverse proxy, set APP_BASE_URL to the public address",
    "and TRUSTED_PROXY_HOPS to the number of proxies. Details: docs/security.md, \"Host allow-list\".",
    "",
  ].join("\n");
}
