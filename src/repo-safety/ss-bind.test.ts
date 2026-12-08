import { describe, expect, it } from "vitest";
import { hostOf, listensOnLoopbackOnly, localListenAddresses } from "../../scripts/lib/ss-bind.mjs";

// S-092 R1: test 77b read the WHOLE `ss -ltn` line, and on Linux the Peer Address column of a listening socket is always
// `0.0.0.0:*`, so a server that listened correctly on 127.0.0.1 still failed. Only the Local Address column counts.
// The three literal lines below are what `ss -ltn` prints (the first one is real output from WSL, checked by the Skeptic).
const HEADER = "State  Recv-Q Send-Q Local Address:Port Peer Address:PortProcess\n";

describe("77b the ss -ltn check reads the Local Address column only", () => {
  it("passes: a socket listening on 127.0.0.1 only (its peer column is 0.0.0.0:*, as on every Linux)", () => {
    const line = "LISTEN 0 5 127.0.0.1:34999 0.0.0.0:*";
    expect(localListenAddresses(line)).toEqual(["127.0.0.1:34999"]);
    expect(listensOnLoopbackOnly(line)).toBe(true);
    expect(listensOnLoopbackOnly(`${HEADER}${line}\n`)).toBe(true); // with the header line and a trailing newline
    expect(listensOnLoopbackOnly("LISTEN 0      511    127.0.0.1:3000      0.0.0.0:*    users:((\"next-server\",pid=4,fd=20))\n")).toBe(true);
  });

  it("fails: a socket listening on every IPv4 address (0.0.0.0)", () => {
    expect(listensOnLoopbackOnly("LISTEN 0 5 0.0.0.0:3000 0.0.0.0:*")).toBe(false);
  });

  it("fails: a wildcard socket in the `*:3000 *:*` form", () => {
    expect(listensOnLoopbackOnly("LISTEN 0 511 *:3000 *:*")).toBe(false);
  });

  it("fails: the IPv6 wildcard, a LAN address, and a mix of loopback and wildcard", () => {
    expect(listensOnLoopbackOnly("LISTEN 0 511 [::]:3000 [::]:*")).toBe(false);
    expect(listensOnLoopbackOnly("LISTEN 0 511 192.168.1.20:3000 0.0.0.0:*")).toBe(false);
    expect(listensOnLoopbackOnly("LISTEN 0 5 127.0.0.1:3000 0.0.0.0:*\nLISTEN 0 5 0.0.0.0:3000 0.0.0.0:*")).toBe(false);
  });

  it("fails when there is no LISTEN line at all (nothing is listening is not 'safe')", () => {
    expect(listensOnLoopbackOnly("")).toBe(false);
    expect(listensOnLoopbackOnly(HEADER)).toBe(false);
  });

  it("hostOf strips only the port", () => {
    expect(hostOf("127.0.0.1:3000")).toBe("127.0.0.1");
    expect(hostOf("[::]:3000")).toBe("[::]");
    expect(hostOf("*:3000")).toBe("*");
  });
});
