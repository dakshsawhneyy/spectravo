// Compose lint (test 62h, rev 2.2.1 F3a/F3c and rev 2.2.2 F3e). Pure function: takes the text of docker-compose.yml and
// returns plain-words problems.
//
//  * the file must PARSE as YAML (a ": " inside an unquoted value breaks the whole file: the Skeptic's finding F3e);
//  * there is no default password: no "change-me" and no ":-" default on any password variable;
//  * all FOUR password places use the ":?" form with the same message: POSTGRES_PASSWORD of the database and the three DATABASE_URL lines;
//  * the message tells an existing install to run `sh install.sh` and NOT to type a new password;
//  * only the web service publishes a port, and only on 127.0.0.1; the database has no `ports` at all.
import yaml from "js-yaml";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});

/** The exact message the four places carry. Kept here so the installer, the README and the tests quote one sentence. */
export const PASSWORD_MESSAGE = "run sh install.sh - an existing install must NOT type a new password";
export const PASSWORD_EXPR = `\${POSTGRES_PASSWORD:?${PASSWORD_MESSAGE}}`;

export function lintCompose(text: string): string[] {
  const problems: string[] = [];

  let parsed: unknown;
  try {
    parsed = yaml.load(text);
  } catch (e) {
    return [`docker-compose.yml does not parse as YAML: ${(e as Error).message.split("\n")[0]} (a ": " or " #" inside an unquoted value breaks it)`];
  }
  const services = obj(obj(parsed).services);
  if (Object.keys(services).length === 0) return ["docker-compose.yml has no services (did the parse break?)"];

  if (/change-me/i.test(text)) problems.push('docker-compose.yml still contains "change-me" (the old public default password)');
  if (/\$\{[A-Za-z_]*PASSWORD[A-Za-z_]*:-/.test(text)) problems.push('a password variable has a ":-" default: use ":?" so a missing password stops Docker instead of silently using a known one');

  // the four places
  const places: [string, unknown][] = [
    ["postgres POSTGRES_PASSWORD", obj(obj(services.postgres).environment).POSTGRES_PASSWORD],
    ["migrate DATABASE_URL", obj(obj(services.migrate).environment).DATABASE_URL],
    ["web DATABASE_URL", obj(obj(services.web).environment).DATABASE_URL],
    ["worker DATABASE_URL", obj(obj(services.worker).environment).DATABASE_URL],
  ];
  for (const [name, value] of places) {
    const v = typeof value === "string" ? value : "";
    const m = v.match(/\$\{POSTGRES_PASSWORD:\?([^}]*)\}/);
    if (!m) {
      problems.push(`${name} does not use \${POSTGRES_PASSWORD:?message}`);
      continue;
    }
    const message = m[1];
    if (!message.includes("sh install.sh")) problems.push(`${name}: the message does not tell the user to run \`sh install.sh\``);
    if (!/\bNOT\b/.test(message) || !/new password/.test(message)) problems.push(`${name}: the message does not say an existing install must NOT type a new password`);
    if (/:\s/.test(message)) problems.push(`${name}: the message contains a colon followed by a space (YAML breaks on it)`);
    if (/\s#/.test(message)) problems.push(`${name}: the message contains " #" (YAML starts a comment there)`);
    if (message !== PASSWORD_MESSAGE) problems.push(`${name}: the message differs from the agreed sentence`);
  }

  // network exposure
  for (const [name, svc] of Object.entries(services)) {
    const ports = obj(svc).ports;
    if (name !== "web") {
      if (ports !== undefined) problems.push(`service "${name}" publishes ports: only web may (the database must stay reachable from inside Docker only)`);
      continue;
    }
    const list = Array.isArray(ports) ? ports : [];
    if (list.length === 0) problems.push('service "web" has no ports entry (expected one starting with 127.0.0.1:)');
    for (const p of list) {
      const s = typeof p === "string" ? p : JSON.stringify(p);
      if (!s.startsWith("127.0.0.1:")) problems.push(`web publishes "${s}": it must start with 127.0.0.1: (the login is basic: failed sign-ins are rate limited, but there is no password reset and the page is plain http)`);
    }
  }
  return problems;
}
