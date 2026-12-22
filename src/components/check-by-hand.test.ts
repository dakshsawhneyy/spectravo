// M5a A5: the check-by-hand screen, rendered to HTML with no database and no browser. The component is PLATFORM-NEUTRAL (design: reusable by X):
// it holds no platform name, and every sentence it shows comes from its props.
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CheckByHand, type CheckByHandProps } from "@/components/check-by-hand";
import { CHECK_MESSAGES, CHECK_OK_CODES, checkByHandWords, confirmedAbsentMessage, doublePostWarning, editWordsNote, postAgainNote } from "@/lib/check-by-hand-words";

const noop = async () => {};
const actions = { live: noop, again: noop, edit: noop };
const VARIANT = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "22222222-2222-4222-8222-222222222222";

function render(over: Partial<CheckByHandProps> & { name?: string; platform?: string } = {}) {
  const { name = "LinkedIn", platform = name === "X" ? "x" : "linkedin", ...rest } = over;
  const words = rest.words ?? checkByHandWords(name, { afterMinutes: 5, minutesLeft: 3, platform });
  return renderToStaticMarkup(h(CheckByHand, { variantId: VARIANT, attemptId: ATTEMPT, open: true, canEdit: true, actions, ...rest, words }));
}

describe("the shared part holds no platform name (a reusable component)", () => {
  const src = readFileSync(path.resolve(__dirname, "check-by-hand.tsx"), "utf8");
  it("its source never names a platform, and imports no platform module", () => {
    expect(src).not.toMatch(/linkedin|bluesky|threads|twitter|\bx\.com\b|\bX\b/i);
    expect(src).not.toMatch(/@\/providers|@\/platforms|platform-name|human-only/);
  });
  it("it has no client code (works with JavaScript off): no 'use client', no hooks", () => {
    expect(src).not.toMatch(/use client|useState|useEffect/);
  });
  it("it renders the same way for another platform: only the words change", () => {
    const li = render();
    const x = render({ name: "X", platform: "x" });
    expect(li).toContain("LinkedIn did not confirm this post");
    expect(x).toContain("X did not confirm this post");
    expect(x).not.toMatch(/LinkedIn|Bluesky/);
    // the structure (every tag and attribute) is the same: strip the words and the two renders are equal
    const shape = (m: string, name: string) => m.replaceAll(name, "NAME").replace(/>[^<]*</g, "><");
    expect(shape(li, "LinkedIn")).toBe(shape(x, "X"));
  });
});

describe("the screen", () => {
  it("gate OPEN: 'It is live' with an optional link, and the two 'not there' choices", () => {
    const m = render();
    expect(m).toContain('data-testid="check-by-hand"');
    expect(m).toContain('data-gate="open"');
    expect(m).toContain("LinkedIn did not confirm this post");
    expect(m).toContain("may or may not be live");
    expect(m).toContain("LinkedIn does not let Spectravo read your posts.");
    expect(m).toContain("Please open LinkedIn, go to your profile and look at Posts.");
    expect(m).toContain("Link to the post (optional)");
    expect(m).toMatch(/<input[^>]*name="link"[^>]*maxLength="2048"|<input[^>]*maxLength="2048"[^>]*name="link"/);
    expect(m).toContain(">It is live<");
    expect(m).toContain("It is not there: send it again");
    expect(m).toContain("It is not there: let me edit");
    expect(m).not.toContain("cbh-gate-note");
  });
  it("'Send again' asks twice: the confirmation lives inside a <details> that is CLOSED, and the confirm field is only there", () => {
    const m = render();
    const details = /<details[^>]*>([\s\S]*?)<\/details>/.exec(m);
    expect(details).not.toBeNull();
    expect(details![0]).not.toMatch(/<details[^>]*\sopen/);
    expect(details![1]).toContain('name="confirm"');
    expect(details![1]).toContain('value="yes"');
    expect(details![1]).toContain("Yes, send it again");
    expect(details![1]).toContain("you will have the same post twice");
    // the confirm field exists nowhere else: the other two forms cannot send again
    expect(m.match(/name="confirm"/g)).toHaveLength(1);
  });
  it("every form carries the post's tab and the attempt it was drawn from", () => {
    const m = render();
    const forms = m.match(/<form[\s\S]*?<\/form>/g)!;
    expect(forms).toHaveLength(3);
    for (const f of forms) {
      expect(f).toContain(`name="variantId" value="${VARIANT}"`);
      expect(f).toContain(`name="attemptId" value="${ATTEMPT}"`);
    }
  });
  it("gate CLOSED: only 'It is live' and a note that says when the other choices open; neither 'not there' button exists", () => {
    const m = render({ open: false, words: checkByHandWords("LinkedIn", { afterMinutes: 5, minutesLeft: 3, platform: "linkedin" }) });
    expect(m).toContain('data-gate="closed"');
    expect(m).toContain("cbh-gate-note");
    expect(m).toContain("in about 3 minutes");
    expect(m).toContain('press &quot;It is live&quot;');
    expect(m).not.toContain("It is not there");
    expect(m).not.toContain('name="confirm"');
    expect(m).toContain(">It is live<");
  });
  it("'Let me edit' is replaced by the reason when the words are frozen by another attempt", () => {
    const m = render({ canEdit: false });
    expect(m).toContain("cbh-edit-blocked");
    expect(m).not.toContain("It is not there: let me edit");
    expect(m).toContain("It is not there: send it again");
  });
  it("it never claims the platform confirmed anything, and nothing here is technical", () => {
    for (const m of [render(), render({ open: false }), render({ canEdit: false })]) {
      const text = m.replace(/<[^>]*>/g, " ");
      expect(text).not.toMatch(/confirmed by LinkedIn/i);
      expect(text).not.toMatch(/\b(API|token|OAuth|status code|webhook|HTTP|JSON|CAS|database|queue|worker)\b/i);
    }
  });
  it("one minute left reads 'minute', not 'minutes'", () => {
    expect(checkByHandWords("LinkedIn", { afterMinutes: 5, minutesLeft: 0.2 }).gateNote).toContain("in about 1 minute)");
    expect(checkByHandWords("LinkedIn", { afterMinutes: 1, minutesLeft: 1 }).gateNote).toContain("opens 1 minute after");
  });
});

describe("the words module is platform-neutral", () => {
  it("a platform with no 'why' entry says nothing about why; one with an entry says it; the name is only ever the one given", () => {
    const x = checkByHandWords("X", { afterMinutes: 15, minutesLeft: 4, platform: "x" });
    expect(JSON.stringify(x)).not.toMatch(/LinkedIn|Bluesky|does not let Spectravo read/);
    const li = checkByHandWords("LinkedIn", { afterMinutes: 5, minutesLeft: 4, platform: "linkedin" });
    expect(li.lines.join(" ")).toContain("LinkedIn does not let Spectravo read your posts.");
    expect(confirmedAbsentMessage("X")).toBe("You looked on X and did not see this post. It can still show up later, and Spectravo cannot check X for you.");
  });
  it("the banner sentences: every code has words, the good ones are marked, and none says 'confirmed by <platform>'", () => {
    for (const [code, text] of Object.entries(CHECK_MESSAGES)) {
      expect(text.length, code).toBeGreaterThan(10);
      expect(text, code).not.toMatch(/LinkedIn|Bluesky/);
    }
    expect([...CHECK_OK_CODES].every((c) => c in CHECK_MESSAGES)).toBe(true);
    expect(CHECK_MESSAGES.checked_live).toContain("confirmed by you");
  });
});

// S-174 F1: looking once is not proof. The warning of design 6b sits on EVERY path that ends in a new post, not only inside the "send it again" box.
describe("F1: the double-post warning on every path that sends it again", () => {
  const WARNING = "If the first one shows up on LinkedIn later, you will have the same post twice. When you are not sure, wait 10 minutes and look again.";
  it("the 'send it again' box AND the 'let me edit' button both carry it (the edit form is the second way to a new post)", () => {
    const m = render();
    const again = /<details[^>]*data-testid="cbh-again"[\s\S]*?<\/details>/.exec(m)?.[0] ?? "";
    const edit = /<form[^>]*data-testid="cbh-edit"[\s\S]*?<\/form>/.exec(m)?.[0] ?? "";
    expect(again).toContain(WARNING);
    expect(edit).toContain(WARNING);
    expect(edit).toContain("Nothing is sent by this button.");
    // the warning is not hidden inside a closed box on the edit path: it is in the form, in plain view
    expect(edit).not.toContain("<details");
  });
  it("the words module: one warning sentence, used by the three notes; the post-again note and the words-form note carry it too", () => {
    expect(doublePostWarning("LinkedIn")).toBe(WARNING);
    expect(editWordsNote("LinkedIn")).toBe(`Nothing is sent when you save. Then press "Post it now" or "Schedule it again" below. ${WARNING}`);
    expect(postAgainNote("LinkedIn")).toBe(`Before you send it again: ${WARNING}`);
    const w = checkByHandWords("LinkedIn", { afterMinutes: 5, minutesLeft: 3 });
    expect(w.againWarning).toContain(WARNING);
    expect(w.editNote).toContain(WARNING);
  });
  it("it names the platform it is given, so X reuses it with no LinkedIn word", () => {
    for (const text of [doublePostWarning("X"), editWordsNote("X"), postAgainNote("X"), checkByHandWords("X", { afterMinutes: 15, minutesLeft: 4 }).editNote]) {
      expect(text).toContain("shows up on X later");
      expect(text).not.toMatch(/LinkedIn|Bluesky/);
    }
  });
  it("the stored sentence says what is KNOWN: never 'Nothing was posted', for any platform name", () => {
    for (const name of ["LinkedIn", "X", "Threads"]) {
      const s = confirmedAbsentMessage(name);
      expect(s).not.toMatch(/Nothing was posted/i);
      expect(s).toContain(`You looked on ${name} and did not see this post.`);
      expect(s).toContain("can still show up later");
      expect(s).toContain(`Spectravo cannot check ${name} for you`);
    }
  });
  it("the banners after 'Let me edit' and after saving the new words carry the warning too", () => {
    expect(CHECK_MESSAGES.checked_edit).toContain("If the first one shows up on {platform} later, you will have the same post twice.");
    expect(CHECK_MESSAGES.check_edited).toContain("If the first one shows up on {platform} later, you will have the same post twice.");
  });
});
