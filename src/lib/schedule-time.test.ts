import { describe, expect, it } from "vitest";
import {
  checkScheduleWindow,
  formatInZone,
  formatUtc,
  isValidTimeZone,
  offsetMinutesAt,
  parseLocal,
  resolveLocalTime,
  wallInZone,
} from "./schedule-time";

const ok = (local: string, zone: string) => {
  const r = resolveLocalTime(local, zone);
  if (!r.ok) throw new Error(`${local} ${zone}: ${r.message}`);
  return r;
};
const iso = (d: Date) => d.toISOString();

describe("normal times", () => {
  it("India has no DST: 22:00 IST is 16:30 UTC all year", () => {
    expect(iso(ok("2026-12-04T22:00", "Asia/Kolkata").utc)).toBe("2026-12-04T16:30:00.000Z");
    expect(iso(ok("2026-07-04T22:00", "Asia/Kolkata").utc)).toBe("2026-07-04T16:30:00.000Z");
    expect(ok("2026-07-04T22:00", "Asia/Kolkata").kind).toBe("normal");
  });
  it("UTC is UTC", () => {
    expect(iso(ok("2026-12-04T22:00", "UTC").utc)).toBe("2026-12-04T22:00:00.000Z");
  });
  it("New York winter (EST, -5) and summer (EDT, -4)", () => {
    expect(iso(ok("2026-01-15T09:00", "America/New_York").utc)).toBe("2026-01-15T14:00:00.000Z");
    expect(iso(ok("2026-07-15T09:00", "America/New_York").utc)).toBe("2026-07-15T13:00:00.000Z");
  });
  it("accepts what <input type=datetime-local> sends, with or without seconds", () => {
    expect(iso(ok("2026-12-04T22:00:00", "UTC").utc)).toBe("2026-12-04T22:00:00.000Z");
  });
});

describe("DST spring-forward: the wall time does not exist (GAP) -> moves FORWARD by the gap", () => {
  it("New York 2026-03-08: 02:30 does not exist -> 03:30 EDT = 07:30 UTC", () => {
    const r = ok("2026-03-08T02:30", "America/New_York");
    expect(r.kind).toBe("gap");
    expect(iso(r.utc)).toBe("2026-03-08T07:30:00.000Z");
    expect(r.resolvedLocal).toBe("2026-03-08T03:30");
    expect(r.note).toMatch(/does not exist/);
    expect(r.note).toMatch(/03:30/);
  });
  it("the minutes on either side of the gap are normal and in order", () => {
    const a = ok("2026-03-08T01:59", "America/New_York");
    const b = ok("2026-03-08T03:00", "America/New_York");
    expect(a.kind).toBe("normal");
    expect(b.kind).toBe("normal");
    expect(iso(a.utc)).toBe("2026-03-08T06:59:00.000Z");
    expect(iso(b.utc)).toBe("2026-03-08T07:00:00.000Z");
    // 02:00 (first minute of the gap) lands exactly on 03:00
    expect(iso(ok("2026-03-08T02:00", "America/New_York").utc)).toBe("2026-03-08T07:00:00.000Z");
  });
  it("Europe/London 2027-03-28: 01:30 does not exist -> 02:30 BST = 01:30 UTC", () => {
    const r = ok("2027-03-28T01:30", "Europe/London");
    expect(r.kind).toBe("gap");
    expect(iso(r.utc)).toBe("2027-03-28T01:30:00.000Z");
    expect(r.resolvedLocal).toBe("2027-03-28T02:30");
  });
  it("a 30-minute gap (Lord Howe, 2026-10-04: 02:00 -> 02:30): 02:15 -> 02:45", () => {
    const r = ok("2026-10-04T02:15", "Australia/Lord_Howe");
    expect(r.kind).toBe("gap");
    expect(r.resolvedLocal).toBe("2026-10-04T02:45");
    expect(iso(r.utc)).toBe("2026-10-03T15:45:00.000Z");
  });
});

describe("DST fall-back: the wall time happens twice (OVERLAP) -> the FIRST occurrence", () => {
  it("New York 2026-11-01: 01:30 happens twice -> the first (EDT) = 05:30 UTC, not 06:30", () => {
    const r = ok("2026-11-01T01:30", "America/New_York");
    expect(r.kind).toBe("overlap");
    expect(iso(r.utc)).toBe("2026-11-01T05:30:00.000Z");
    expect(r.note).toMatch(/twice/);
    expect(r.resolvedLocal).toBe("2026-11-01T01:30");
  });
  it("00:59 and 02:00 around it are normal", () => {
    expect(ok("2026-11-01T00:59", "America/New_York").kind).toBe("normal");
    expect(iso(ok("2026-11-01T02:00", "America/New_York").utc)).toBe("2026-11-01T07:00:00.000Z");
    expect(ok("2026-11-01T02:30", "America/New_York").kind).toBe("normal");
  });
  it("Europe/London 2027-10-31: 01:30 twice -> first (BST) = 00:30 UTC", () => {
    const r = ok("2027-10-31T01:30", "Europe/London");
    expect(r.kind).toBe("overlap");
    expect(iso(r.utc)).toBe("2027-10-31T00:30:00.000Z");
  });
  it("a 30-minute overlap (Lord Howe, 2026-04-05: 01:30 -> 02:00 repeats) -> first", () => {
    const r = ok("2026-04-05T01:45", "Australia/Lord_Howe");
    expect(r.kind).toBe("overlap");
    expect(iso(r.utc)).toBe("2026-04-04T14:45:00.000Z");
  });
});

describe("round trip over a whole year, every 30 minutes, in zones with different rules", () => {
  for (const zone of ["America/New_York", "Europe/London", "Australia/Lord_Howe", "Asia/Kolkata", "Pacific/Chatham", "Australia/Sydney"]) {
    it(zone, () => {
      const start = Date.UTC(2026, 0, 1);
      let gaps = 0;
      let overlaps = 0;
      for (let t = start; t < start + 365 * 86_400_000; t += 30 * 60_000) {
        const instant = new Date(t);
        const local = wallInZone(instant, zone);
        const r = ok(local, zone);
        if (r.kind === "normal") {
          expect(r.utc.getTime()).toBe(t); // every normal wall time gives back exactly the instant it came from
        } else if (r.kind === "overlap") {
          overlaps += 1;
          expect(r.utc.getTime()).toBeLessThanOrEqual(t); // we pick the first of the two
          expect(wallInZone(r.utc, zone)).toBe(local); // and it really shows that wall time
        }
        // The result must always show the clock the user sees (or, in a gap, a later one).
        if (r.kind === "gap") gaps += 1;
      }
      expect(gaps).toBe(0); // wallInZone() only produces wall times that exist
      if (zone === "Asia/Kolkata") expect(overlaps).toBe(0);
      else expect(overlaps).toBeGreaterThan(0);
    });
  }
  it("every gap time on a spring-forward day resolves to something that exists and is not earlier", () => {
    for (let m = 0; m < 60; m += 5) {
      const local = `2026-03-08T02:${String(m).padStart(2, "0")}`;
      const r = ok(local, "America/New_York");
      expect(r.kind).toBe("gap");
      expect(wallInZone(r.utc, "America/New_York")).toBe(`2026-03-08T03:${String(m).padStart(2, "0")}`);
    }
  });
});

describe("bad input", () => {
  it("impossible dates and times", () => {
    for (const bad of ["2026-02-30T10:00", "2026-13-01T10:00", "2026-01-01T25:00", "2026-01-01T10:60", "", "tomorrow", "2026-01-01"]) {
      const r = resolveLocalTime(bad, "UTC");
      expect(r).toMatchObject({ ok: false, code: "bad_time" });
    }
  });
  it("unknown zone names", () => {
    expect(resolveLocalTime("2026-01-01T10:00", "Mars/Base")).toMatchObject({ ok: false, code: "bad_zone" });
    expect(resolveLocalTime("2026-01-01T10:00", "")).toMatchObject({ ok: false, code: "bad_zone" });
    expect(isValidTimeZone("x".repeat(200))).toBe(false);
  });
  it("2028-02-29 exists (leap year), 2027-02-29 does not", () => {
    expect(parseLocal("2028-02-29T10:00")).not.toBeNull();
    expect(parseLocal("2027-02-29T10:00")).toBeNull();
  });
});

describe("window and display", () => {
  const now = new Date("2026-12-03T10:00:00Z");
  it("must be in the future", () => {
    expect(checkScheduleWindow(new Date("2026-12-03T10:00:00Z"), now)).toMatchObject({ ok: false, code: "in_the_past" });
    expect(checkScheduleWindow(new Date("2026-12-03T09:59:00Z"), now)).toMatchObject({ ok: false, code: "in_the_past" });
    expect(checkScheduleWindow(new Date("2026-12-03T10:00:01Z"), now)).toEqual({ ok: true });
  });
  it("not more than 366 days ahead", () => {
    expect(checkScheduleWindow(new Date("2027-12-04T10:00:00Z"), now)).toEqual({ ok: true });
    expect(checkScheduleWindow(new Date("2028-01-01T10:00:00Z"), now)).toMatchObject({ ok: false, code: "too_far" });
  });
  it("shows a time in the user's zone, and the UTC equivalent", () => {
    const t = new Date("2026-12-04T16:30:00Z");
    expect(formatInZone(t, "Asia/Kolkata")).toContain("22:00");
    expect(formatUtc(t)).toBe("2026-12-04 16:30 UTC");
    expect(formatInZone(t, "not a zone")).toContain("16:30"); // falls back to UTC instead of throwing
  });
  it("offsets", () => {
    expect(offsetMinutesAt(Date.UTC(2026, 6, 1), "Asia/Kolkata")).toBe(330);
    expect(offsetMinutesAt(Date.UTC(2026, 6, 1), "America/New_York")).toBe(-240);
    expect(offsetMinutesAt(Date.UTC(2026, 0, 1), "America/New_York")).toBe(-300);
  });
});
