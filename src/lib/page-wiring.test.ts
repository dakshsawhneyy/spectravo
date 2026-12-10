import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// S-130: the empty list of posts (src/app/page.tsx) is drawn from the real facts: is a Bluesky account connected AND working?
// A connection that needs reconnecting is not "connected": the list must still say how to send.
const src = readFileSync("src/app/page.tsx", "utf8").replace(/\s+/g, " ");

describe("the empty list of posts on the home page", () => {
  it("asks emptyListWords with 'a Bluesky connection exists AND its status is active'", () => {
    expect(src).toContain('emptyListWords(!!connection && connection.status === "active")');
    expect(src).not.toMatch(/emptyListWords\((true|false|!!connection\))/);
  });
  it("draws the three parts of the words, with the first step as a link to the writing screen, inside the element the tests look for", () => {
    expect(src).toContain('data-testid="empty-list"');
    expect(src).toContain("{listWords.lead}");
    expect(src).toMatch(/<Link [^>]*href="\/compose"[^>]*>\{listWords\.link\}<\/Link>/);
    expect(src).toContain("{listWords.after}");
  });
  it("shows it only when there are no posts", () => {
    expect(src).toMatch(/rows\.length === 0 \?[^]*empty-list/);
  });
});
