// `.env.example` check (test 62b). The file is public and people copy it to `.env`, so it must hold PLACEHOLDERS only.
// Pure function: takes the file text, returns plain-words problems.

/** Values that may appear in .env.example besides "empty". Every entry is a harmless default, not a secret. */
export const PLACEHOLDER_VALUES = new Set(["1", "http://localhost:3000", "15", "3000"]);

/** Keys that carry or name a secret: they must be EMPTY in the example file (a placeholder here is still a default password). */
const SECRET_KEY = /(PASSWORD|SECRET|TOKEN|WEBHOOK|TOPIC|API_?KEY)/i;
const SECRET_EXACT = /^ENCRYPTION_KEY(_V\d+)?$/;

/** The one URL form allowed for the host-side DATABASE_URL: an obvious placeholder in the password position. */
const DB_URL_PLACEHOLDER = /^postgres(?:ql)?:\/\/[A-Za-z0-9_]+:YOUR_DB_PASSWORD@(?:localhost|127\.0\.0\.1)(?::\d+)?\/[A-Za-z0-9_]+$/;

export interface EnvLine {
  line: number;
  key: string;
  value: string;
}

export function parseEnvExample(text: string): EnvLine[] {
  const out: EnvLine[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const eq = line.indexOf("=");
    if (eq < 1) return;
    out.push({ line: i + 1, key: line.slice(0, eq).trim(), value: line.slice(eq + 1).trim() });
  });
  return out;
}

export function lintEnvExample(text: string): string[] {
  const problems: string[] = [];
  const lines = parseEnvExample(text);
  if (lines.length === 0) problems.push(".env.example holds no KEY=value lines (did the parse break?)");

  for (const { line, key, value } of lines) {
    const where = `.env.example line ${line} (${key})`;
    if (key === "DATABASE_URL") {
      if (!DB_URL_PLACEHOLDER.test(value)) problems.push(`${where}: must be postgres://<user>:YOUR_DB_PASSWORD@localhost:<port>/<db> (an obvious placeholder, never a working password)`);
      continue;
    }
    if (SECRET_EXACT.test(key) || SECRET_KEY.test(key)) {
      if (value !== "") problems.push(`${where}: a secret-bearing key must be empty in the example file`);
      continue;
    }
    if (value !== "" && !PLACEHOLDER_VALUES.has(value) && key !== "COMPOSE_PROJECT_NAME") {
      problems.push(`${where}: value is neither empty nor on the placeholder list`);
    }
    if (key === "COMPOSE_PROJECT_NAME" && value !== "") problems.push(`${where}: must be empty (install.sh fills it in)`);
  }

  // The old public default must be gone everywhere in the file, comments included.
  text.split(/\r?\n/).forEach((raw, i) => {
    if (/change-me/i.test(raw)) problems.push(`.env.example line ${i + 1}: contains "change-me" (the old public default password)`);
  });
  return problems;
}
