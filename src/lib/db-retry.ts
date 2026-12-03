// Transient database errors (Postgres restarting, a dropped connection, "too many clients" during
// a restart) should not lose an outcome we ALREADY KNOW. Example: Bluesky answered "posted", then
// Postgres restarted before we wrote it down. Retrying the write for a few seconds saves the
// resolver a lookup; if it still fails, the attempt row stays 'started' and the resolver
// (resolve-unknown.ts) settles it by asking the platform. Either way nothing is posted twice:
// every write here is a compare-and-set, so repeating one is harmless.

const TRANSIENT_CODE_PREFIXES = ["08", "53", "57"]; // connection exceptions, resources, operator intervention (shutdown/restart)
const TRANSIENT_MESSAGE = /connection terminated|connection refused|econnrefused|econnreset|etimedout|ehostunreach|timeout exceeded when trying to connect|the database system is (starting up|shutting down)|server closed the connection|terminating connection|read econnreset/i;

export function isTransientDbError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "string" ? e.code : "";
  if (TRANSIENT_CODE_PREFIXES.some((p) => code.startsWith(p))) return true;
  if (["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EAI_AGAIN"].includes(code)) return true;
  return typeof e?.message === "string" && TRANSIENT_MESSAGE.test(e.message);
}

/** Runs `fn`; on a transient database error waits (0.5 s, 1 s, 2 s, ...) and runs it again, up to `tries` times. */
export async function withDbRetry<T>(
  fn: () => Promise<T>,
  opts: { tries?: number; baseDelayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const tries = opts.tries ?? 6;
  const base = opts.baseDelayMs ?? 500;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= tries || !isTransientDbError(err)) throw err;
      await sleep(base * 2 ** (attempt - 1));
    }
  }
}
