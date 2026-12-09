import { describe, expect, it } from "vitest";
import { connectHref, draftPath, returnUrl, safeReturnPath } from "@/lib/return-path";

// S-093: "connect first, then come back to the draft". The return address travels through a URL and a form field, so it is
// never trusted: only the composer's own two kinds of address are accepted.
const ID = "3f2a9c1e-5b7d-4e08-9a41-0c6d2b8f7e15";

describe("safeReturnPath", () => {
  it("accepts the new-draft page and a draft by id", () => {
    expect(safeReturnPath("/compose")).toBe("/compose");
    expect(safeReturnPath(`/compose/${ID}`)).toBe(`/compose/${ID}`);
    expect(safeReturnPath(`/compose/${ID.toUpperCase()}`)).toBe(`/compose/${ID.toUpperCase()}`);
  });

  it.each([
    "//evil.example.com",
    "//evil.example.com/compose",
    "https://evil.example.com/compose",
    "http://localhost:3000/compose",
    "/\\evil.example.com",
    "\\\\evil.example.com",
    "/compose/",
    "/compose//evil.example.com",
    "/compose/../posts",
    "/compose/..%2fposts",
    `/compose/${ID}/extra`,
    `/compose/${ID}?next=//evil`,
    `/compose/${ID}#x`,
    "/compose?x=1",
    "/COMPOSE",
    `/Compose/${ID}`,
    `/COMPOSE/${ID}`,
    "/compose/not-a-uuid",
    "/posts",
    "/",
    "/api/anything",
    "javascript:alert(1)",
    "/compose\n",
    "/compose ",
    " /compose",
    "",
  ])("drops %j", (bad) => {
    expect(safeReturnPath(bad)).toBeNull();
  });

  it("drops things that are not strings", () => {
    for (const v of [null, undefined, 5, {}, [], ["/compose"], new File([], "x")]) expect(safeReturnPath(v)).toBeNull();
  });
});

describe("the three addresses", () => {
  it("connectHref points at the connect screen and carries the return path (encoded); a bad path is left out", () => {
    expect(connectHref(`/compose/${ID}`)).toBe(`/?next=${encodeURIComponent(`/compose/${ID}`)}`);
    expect(connectHref("/compose")).toBe("/?next=%2Fcompose");
    expect(connectHref("//evil.example.com")).toBe("/#connect");
    expect(connectHref(null)).toBe("/#connect");
  });

  it("returnUrl comes back to the draft with a one-word note; no valid path = null (the caller uses the plain Posts page)", () => {
    expect(returnUrl(`/compose/${ID}`, "connected")).toBe(`/compose/${ID}?c=connected`);
    expect(returnUrl("/compose", "connected")).toBe("/compose?c=connected");
    expect(returnUrl("https://evil.example.com", "connected")).toBeNull();
    expect(returnUrl(null, "connected")).toBeNull();
  });

  it("draftPath: a saved draft has its own address, an unsaved one comes back to a new draft", () => {
    expect(draftPath(ID)).toBe(`/compose/${ID}`);
    expect(draftPath(null)).toBe("/compose");
    expect(draftPath("not-a-uuid")).toBe("/compose");
  });

  it("the round trip: composer -> connect screen -> back, for a saved draft and for an empty one", () => {
    for (const id of [ID, null]) {
      const out = connectHref(draftPath(id));
      const next = decodeURIComponent(new URL(out, "http://x").searchParams.get("next") ?? "");
      expect(returnUrl(next, "connected")).toBe(`${draftPath(id)}?c=connected`);
    }
  });
});
