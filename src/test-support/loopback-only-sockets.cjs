"use strict";
// TEST-ONLY guard for a server process started by a test: every outgoing socket to a host that is not loopback (or on A6_ALLOW_HOSTS, the test
// Postgres) is refused BEFORE any name lookup, and one line is written to stderr. It is loaded with NODE_OPTIONS=--require, so it covers undici's
// fetch, tls.connect and anything else that ends in net.Socket#connect. Why: the built app is started with NODE_ENV=test so that its LinkedIn
// address is FakeLinkedIn's; if that switch ever failed to take, the app would otherwise talk to the real linkedin.com. With this file it cannot.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- a CommonJS file loaded with --require
const net = require("node:net");

const allowed = new Set(["127.0.0.1", "localhost", "::1", ...String(process.env.A6_ALLOW_HOSTS || "").split(",").map((h) => h.trim()).filter(Boolean)]);
const original = net.Socket.prototype.connect;

net.Socket.prototype.connect = function guardedConnect(...args) {
  const first = args[0];
  let host;
  if (first && typeof first === "object" && !Array.isArray(first)) {
    if (first.path) return original.apply(this, args); // a unix socket
    host = first.host || "localhost";
  } else if (typeof first === "string" && Number.isNaN(Number(first))) {
    return original.apply(this, args); // a unix socket path
  } else {
    host = typeof args[1] === "string" ? args[1] : "localhost";
  }
  if (!allowed.has(String(host).replace(/^\[|\]$/g, ""))) {
    process.stderr.write(`LOOPBACK-GUARD: refused a connection to ${host}\n`);
    const err = new Error("the test guard refuses a connection to a host that is not loopback");
    err.code = "ECONNREFUSED";
    process.nextTick(() => this.destroy(err));
    return this;
  }
  return original.apply(this, args);
};
