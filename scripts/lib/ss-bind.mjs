// Reads the output of `ss -ltn` and says which addresses a port is listening on (test 77b, Linux only).
//
// `ss -ltn` prints one line per listening socket:
//
//   State   Recv-Q  Send-Q  Local Address:Port  Peer Address:Port  Process
//   LISTEN  0       5       127.0.0.1:34999     0.0.0.0:*
//
// Only the LOCAL address (4th column) says where the server listens. The PEER address column of a listening socket is
// always `0.0.0.0:*` (or `*:*`) on Linux, so a check that looks at the whole line fails on every correct server (S-092 R1).

/** The local "address:port" of every LISTEN line in `ss -ltn` output (the header and other lines are skipped). */
export function localListenAddresses(ssOutput) {
  const out = [];
  for (const line of String(ssOutput).split("\n")) {
    const cols = line.trim().split(/\s+/);
    if (cols[0] !== "LISTEN") continue; // the header line starts with "State"
    if (cols.length >= 4) out.push(cols[3]);
  }
  return out;
}

/** "127.0.0.1:3000" -> "127.0.0.1", "[::]:3000" -> "[::]", "*:3000" -> "*" */
export function hostOf(localAddress) {
  const i = localAddress.lastIndexOf(":");
  return i < 0 ? localAddress : localAddress.slice(0, i);
}

/**
 * True only when there is at least one LISTEN line and EVERY local address is exactly 127.0.0.1.
 * Wildcards (0.0.0.0, *, [::]) and any other address make it false.
 */
export function listensOnLoopbackOnly(ssOutput) {
  const hosts = localListenAddresses(ssOutput).map(hostOf);
  return hosts.length > 0 && hosts.every((h) => h === "127.0.0.1");
}
