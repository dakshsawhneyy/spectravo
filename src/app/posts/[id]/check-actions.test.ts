// The four Server Actions of the check-by-hand screen, with the session, the redirect and the real work stubbed: what they pass on, and where they send the person.
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: Array<[string, unknown]> = [];
let user: { userId: string; workspaceId: string; email: string } | null = { userId: "u", workspaceId: "ws", email: "a@b.test" };
let answer: unknown = { ok: true, code: "checked_live", postId: "post-1", platform: "linkedin" };

class Redirect extends Error {
  constructor(public to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Redirect(to); } }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => user }));
vi.mock("@/lib/check-by-hand", () => ({
  markLive: async (i: unknown) => { calls.push(["markLive", i]); return answer; },
  sendAgain: async (i: unknown) => { calls.push(["sendAgain", i]); return answer; },
  letMeEdit: async (i: unknown) => { calls.push(["letMeEdit", i]); return answer; },
  editTabText: async (i: unknown) => { calls.push(["editTabText", i]); return answer; },
}));

import { letMeEditAction, markLiveAction, saveEditedTextAction, sendAgainAction } from "./check-actions";

const V = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";
const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const go = async (fn: (f: FormData) => Promise<void>, f: FormData) => {
  try {
    await fn(f);
  } catch (e) {
    if (e instanceof Redirect) return e.to;
    throw e;
  }
  throw new Error("no redirect");
};

beforeEach(() => {
  calls.length = 0;
  user = { userId: "u", workspaceId: "ws", email: "a@b.test" };
  answer = { ok: true, code: "checked_live", postId: "post-1", platform: "linkedin" };
});

describe("check-by-hand Server Actions", () => {
  it("signed out: sent to the front page, nothing is called", async () => {
    user = null;
    for (const [fn, f] of [[markLiveAction, form({ variantId: V, attemptId: A })], [sendAgainAction, form({ variantId: V, attemptId: A, confirm: "yes" })], [letMeEditAction, form({ variantId: V, attemptId: A })], [saveEditedTextAction, form({ variantId: V })]] as const) {
      expect(await go(fn, f)).toBe("/");
    }
    expect(calls).toEqual([]);
  });
  it("a bad id is refused before anything is called", async () => {
    expect(await go(markLiveAction, form({ variantId: "nope", attemptId: A }))).toBe("/?p=bad_request");
    expect(await go(sendAgainAction, form({ variantId: V, attemptId: "../x" }))).toBe("/?p=bad_request");
    expect(await go(letMeEditAction, form({ variantId: V }))).toBe("/?p=bad_request");
    expect(await go(saveEditedTextAction, form({ variantId: "x" }))).toBe("/?p=bad_request");
    expect(calls).toEqual([]);
  });
  it("It is live: the workspace comes from the SESSION (never the form), the link is passed on as typed, the person lands on the post with a fixed code and the platform", async () => {
    const to = await go(markLiveAction, form({ variantId: V, attemptId: A, link: "https://www.linkedin.com/posts/abc", workspaceId: "other-ws" }));
    expect(to).toBe("/posts/post-1?m=checked_live&pl=linkedin");
    expect(calls).toEqual([["markLive", { workspaceId: "ws", variantId: V, attemptId: A, link: "https://www.linkedin.com/posts/abc" }]]);
  });
  it("Send again: the confirm is true ONLY for the exact value 'yes'", async () => {
    answer = { ok: true, code: "checked_again", postId: "post-1", platform: "linkedin" };
    for (const [value, expected] of [["yes", true], ["Yes", false], ["true", false], ["1", false], ["", false], [undefined, false]] as const) {
      calls.length = 0;
      await go(sendAgainAction, form(value === undefined ? { variantId: V, attemptId: A } : { variantId: V, attemptId: A, confirm: value }));
      expect(calls).toEqual([["sendAgain", { workspaceId: "ws", variantId: V, attemptId: A, confirmed: expected }]]);
    }
  });
  it("a refusal goes back to the post with its code; a platform that is not on the closed list is dropped; no post id = the front page", async () => {
    answer = { ok: false, code: "check_too_early", message: "m", postId: "post-9", platform: "linkedin" };
    expect(await go(sendAgainAction, form({ variantId: V, attemptId: A, confirm: "yes" }))).toBe("/posts/post-9?m=check_too_early&pl=linkedin");
    answer = { ok: false, code: "check_changed", message: "m", postId: "post-9", platform: "evil&m=x" };
    expect(await go(letMeEditAction, form({ variantId: V, attemptId: A }))).toBe("/posts/post-9?m=check_changed");
    answer = { ok: false, code: "check_not_found", message: "m" };
    expect(await go(letMeEditAction, form({ variantId: V, attemptId: A }))).toBe("/?p=not_found");
  });
  it("saving new words passes what the page showed (revision, old text) and the new text, workspace from the session", async () => {
    answer = { ok: true, code: "check_edited", postId: "post-1", platform: "linkedin" };
    const to = await go(saveEditedTextAction, form({ variantId: V, seenRevision: "7", seenText: "old", newText: "new words" }));
    expect(to).toBe("/posts/post-1?m=check_edited&pl=linkedin");
    expect(calls).toEqual([["editTabText", { workspaceId: "ws", variantId: V, seenRevision: 7, seenText: "old", newText: "new words" }]]);
  });
});
