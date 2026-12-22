// Harness for test 64 ("never logged, never in an error message"): capture everything a piece of code writes to the console and to
// stdout/stderr, then assert that none of a list of secret values appears in it. Later slices (A1, A2, B1) use it on the OAuth code.
// On failure the message says WHICH secret (by its label) and WHERE, never the value itself.

export interface Captured {
  text: () => string;
  restore: () => void;
}

/** Start capturing console.* and process.stdout/stderr writes. Call restore() (use try/finally) when done. */
export function captureOutput(): Captured {
  const chunks: string[] = [];
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const original = Object.fromEntries(methods.map((m) => [m, console[m]])) as Record<(typeof methods)[number], (...a: unknown[]) => void>;
  const stdoutWrite = process.stdout.write.bind(process.stdout);
  const stderrWrite = process.stderr.write.bind(process.stderr);

  for (const m of methods) {
    console[m] = (...args: unknown[]) => {
      chunks.push(args.map((a) => (typeof a === "string" ? a : safeJson(a))).join(" "));
    };
  }
  const grab = (chunk: unknown) => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk as Uint8Array).toString("utf8"));
    return true;
  };
  process.stdout.write = grab as typeof process.stdout.write;
  process.stderr.write = grab as typeof process.stderr.write;

  return {
    text: () => chunks.join("\n"),
    restore: () => {
      for (const m of methods) console[m] = original[m];
      process.stdout.write = stdoutWrite;
      process.stderr.write = stderrWrite;
    },
  };
}

function safeJson(value: unknown): string {
  try {
    return value instanceof Error ? `${value.name}: ${value.message}\n${value.stack ?? ""}` : JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Throws if any of the secrets (label -> value) occurs in `text`. Values shorter than 4 characters are ignored (they match anything). */
export function assertNoSecrets(text: string, secrets: Record<string, string>, where = "output"): void {
  const leaked = Object.entries(secrets)
    .filter(([, value]) => value.length >= 4 && text.includes(value))
    .map(([label]) => label);
  if (leaked.length > 0) throw new Error(`${where} contains the secret value(s): ${leaked.join(", ")}`);
}
