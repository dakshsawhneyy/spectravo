// S-277 L5: the footer of every docs page used to say "if a sentence here and the app disagree, the app is right". Three app sentences are
// stale today (the docs are right and the app is wrong), so the footer must not send the reader to trust the app. Rendered with the real component.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DocPage } from "~/components/docs/doc-page";
import { DOCS_WRITTEN_AGAINST } from "~/lib/docs/app-facts";

const html = () => renderToStaticMarkup(<DocPage current="/docs/install/" h1="A page" lead="A short lead for the test page."><p>Body of the test page.</p></DocPage>);
const flat = () => html().replace(/<[^>]*>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, " ");

describe("S-277 L5: the footer of a docs page does not say the app is right", () => {
  it("does not tell the reader to trust the app over the page", () => {
    expect(flat()).not.toMatch(/the app is right/i);
    expect(flat()).not.toMatch(/app is always right/i);
  });

  it("says the pages can fall behind, and asks the reader to open an issue when a sentence and the app disagree", () => {
    expect(flat()).toContain("a page can fall behind");
    expect(flat()).toContain("If a sentence here and the app disagree, please open an issue in the project's repository.");
  });

  it("still says what the pages were written against (branch, commit, date)", () => {
    const { branch, commit, date } = DOCS_WRITTEN_AGAINST;
    expect(flat()).toContain(`on the ${branch} branch at commit ${commit} (${date})`);
  });
});
