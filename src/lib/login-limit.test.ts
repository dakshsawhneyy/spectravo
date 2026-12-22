import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOGIN_LIMITS, bucketKeys, clientAddress, normalizeEmail, resetProxyWarning, trustedProxyHops, waitMinutes } from "./login-limit";
import { lockedMessage } from "./login-messages";

const headers = (xff?: string) => ({ get: (n: string) => (n.toLowerCase() === "x-forwarded-for" ? (xff ?? null) : null) });

describe("S-136 login limits: the numbers", () => {
  it("are the documented ones (docs/security.md quotes these)", () => {
    expect(LOGIN_LIMITS).toEqual({ windowMinutes: 15, pair: 5, account: 20, ip: 30, known: 10 });
  });
  it("the narrow bucket is the smallest and the global ones are larger (so an attacker cannot lock the owner's own address with a few guesses)", () => {
    expect(LOGIN_LIMITS.pair).toBeLessThan(LOGIN_LIMITS.account);
    expect(LOGIN_LIMITS.account).toBeLessThanOrEqual(LOGIN_LIMITS.ip);
  });
});

describe("S-136 clientAddress: X-Forwarded-For is not believed unless a proxy is declared", () => {
  it("ignores a client-written X-Forwarded-For when no proxy is declared (a spoofed value must not buy a fresh allowance)", () => {
    expect(clientAddress(headers("198.51.100.7"), 0)).toBe("unknown");
    expect(clientAddress(headers("1.1.1.1, 2.2.2.2"), 0)).toBe("unknown");
    expect(clientAddress(headers(), 0)).toBe("unknown");
  });
  it("with one proxy: the LAST entry (the one the proxy appended), not the first (the one the client wrote)", () => {
    expect(clientAddress(headers("6.6.6.6, 198.51.100.7"), 1)).toBe("198.51.100.7");
    expect(clientAddress(headers("198.51.100.7"), 1)).toBe("198.51.100.7");
  });
  it("with two proxies: the second from the right", () => {
    expect(clientAddress(headers("6.6.6.6, 198.51.100.7, 10.0.0.2"), 2)).toBe("198.51.100.7");
  });
  it("fewer entries than proxies, a missing header or garbage: 'unknown' (shared bucket), never a made-up address", () => {
    expect(clientAddress(headers("198.51.100.7"), 2)).toBe("unknown");
    expect(clientAddress(headers(), 1)).toBe("unknown");
    expect(clientAddress(headers("not-an-address"), 1)).toBe("unknown");
    expect(clientAddress(headers("evil.example.com:80"), 1)).toBe("unknown");
  });
  it("an IPv4-mapped IPv6 address is the IPv4 address; a plain IPv6 address counts as its whole /64", () => {
    expect(clientAddress(headers("::ffff:198.51.100.7"), 1)).toBe("198.51.100.7");
    const a = clientAddress(headers("2001:db8:1:2:aaaa:bbbb:cccc:dddd"), 1);
    const b = clientAddress(headers("2001:db8:1:2::1"), 1);
    const c = clientAddress(headers("2001:db8:1:3::1"), 1);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toBe("2001:db8:1:2::/64");
  });
  it("TRUSTED_PROXY_HOPS: 0 by default, a whole number from 0 to 5, anything else is 0", () => {
    expect(trustedProxyHops({})).toBe(0);
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "1" })).toBe(1);
    expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: "5" })).toBe(5);
    for (const bad of ["-1", "6", "1.5", "one", "", " "]) expect(trustedProxyHops({ TRUSTED_PROXY_HOPS: bad }), bad).toBe(0);
  });
});

describe("S-136 bucket keys", () => {
  it("the same typing gives the same keys; case and spaces in the email do not make a new bucket", () => {
    expect(bucketKeys(" Owner@Example.com ", "203.0.113.5")).toEqual(bucketKeys("owner@example.com", "203.0.113.5"));
    expect(normalizeEmail("  A@B.C ")).toBe("a@b.c");
  });
  it("the three buckets never share a key, and the pair key depends on both parts", () => {
    const k = bucketKeys("a@example.com", "203.0.113.5");
    expect(new Set(Object.values(k)).size).toBe(3);
    expect(bucketKeys("a@example.com", "203.0.113.6").pair).not.toBe(k.pair);
    expect(bucketKeys("a@example.com", "203.0.113.6").account).toBe(k.account);
    expect(bucketKeys("b@example.com", "203.0.113.5").ip).toBe(k.ip);
  });
  it("keys are hashes: the typed email and the address are not in them", () => {
    const k = JSON.stringify(bucketKeys("owner@example.com", "203.0.113.5"));
    expect(k).not.toContain("owner");
    expect(k).not.toContain("203.0.113");
  });
  it("an absurdly long email is cut, so one attacker cannot make endless distinct keys out of one prefix", () => {
    expect(normalizeEmail("a".repeat(1000) + "@x.test")).toHaveLength(320);
  });
});

describe("S-136 the words on screen", () => {
  it("waitMinutes rounds up and stays between 1 and the window", () => {
    expect(waitMinutes(1)).toBe(1);
    expect(waitMinutes(61)).toBe(2);
    expect(waitMinutes(900)).toBe(15);
    expect(waitMinutes(99999)).toBe(15);
  });
  it("the lockout sentence uses the wait only if it is a whole number from 1 to 15 (the address bar is attacker-editable)", () => {
    expect(lockedMessage("7")).toContain("about 7 minutes");
    expect(lockedMessage("1")).toContain("about 1 minute and");
    for (const hostile of ["<script>", "0", "16", "-3", "7.5", "99", "1e3", undefined, ""]) expect(lockedMessage(hostile), String(hostile)).toContain("about 15 minutes");
  });
  it("the lockout sentence does not say which rule fired or whether the email exists", () => {
    const m = lockedMessage("5").toLowerCase();
    for (const word of ["no such", "unknown", "does not exist", "not found", "account is", "your ip", "address"]) expect(m).not.toContain(word);
  });
});

// S-137 F5 / S-141 R1: a request with fewer X-Forwarded-For entries than TRUSTED_PROXY_HOPS shares the address "unknown" and the app says so, once.
// BUT Next's own server fills in a missing header with the connecting socket's address before the app sees it (pinned in
// login-limit-texts.test.ts), so a real request has at least one entry: with TRUSTED_PROXY_HOPS=1 the warning can never fire, with 2 or more it can.
// The tests below therefore feed clientAddress() what Next really delivers (nextDelivers), not a hand-made empty bag, for the scenario that matters.
const nextDelivers = (xff: string | undefined, socketAddress: string) => headers(xff ?? socketAddress); // Next: `req.headers['x-forwarded-for'] ??= socket.remoteAddress`
describe("S-137 F5 / S-141 R1: one warning when requests carry fewer X-Forwarded-For entries than TRUSTED_PROXY_HOPS", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    resetProxyWarning();
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    resetProxyWarning();
  });

  it("R1, hops=1 as Next delivers it: a proxy that adds no header leaves the proxy's own socket address as the only entry, so the visitor is counted under THAT address and NO warning is written (the docs say exactly this)", () => {
    expect(clientAddress(nextDelivers(undefined, "172.18.0.2"), 1)).toBe("172.18.0.2");
    expect(clientAddress(nextDelivers(undefined, "172.18.0.2"), 1)).toBe("172.18.0.2"); // every visitor: the same one
    expect(warn).not.toHaveBeenCalled();
  });

  it("R1, hops=2 as Next delivers it: only the socket entry is there, one entry short: address 'unknown' and the warning, once", () => {
    for (let i = 0; i < 4; i++) expect(clientAddress(nextDelivers(undefined, "172.18.0.2"), 2)).toBe("unknown");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("R1, hops=2 with a client-written first entry and the proxy's own: enough entries, silent (the n-th from the right counts)", () => {
    expect(clientAddress(nextDelivers("6.6.6.6, 198.51.100.7", "172.18.0.2"), 2)).toBe("6.6.6.6");
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns ONCE, however many such requests come (a flood must not flood the log)", () => {
    for (let i = 0; i < 5; i++) expect(clientAddress(headers(), 3)).toBe("unknown");
    expect(clientAddress(headers("198.51.100.7"), 2)).toBe("unknown");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("the sentence names the setting and the declared number and contains no header value and no address", () => {
    clientAddress(headers("198.51.100.7, not-an-address-xyz"), 3);
    const text = String(warn.mock.calls[0][0]);
    expect(text).toContain("TRUSTED_PROXY_HOPS is 3");
    expect(text).toContain("X-Forwarded-For");
    expect(text).not.toContain("198.51.100.7");
    expect(text).not.toContain("not-an-address-xyz");
  });

  it("is silent when nothing is wrong: no proxy declared (spoofed headers are simply ignored), or enough entries", () => {
    clientAddress(headers(), 0);
    clientAddress(headers("198.51.100.7"), 0);
    clientAddress(headers("198.51.100.7"), 1);
    clientAddress(headers("6.6.6.6, 198.51.100.7"), 1);
    clientAddress(headers("6.6.6.6, 198.51.100.7"), 2);
    expect(warn).not.toHaveBeenCalled();
  });

  it("garbage in a PRESENT entry is not 'too few entries': no warning (it is the proxy's value, not a missing one)", () => {
    expect(clientAddress(headers("not-an-address"), 1)).toBe("unknown");
    expect(warn).not.toHaveBeenCalled();
  });
});
