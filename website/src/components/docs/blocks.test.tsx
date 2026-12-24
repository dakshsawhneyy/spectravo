// S-277 L4: the notes on a docs page are not 'complementary' landmarks. An <aside> without a name, twice on one page, made axe report
// `landmark-unique` (12 hits on /docs/install/, /docs/where-to-run/ and /docs/connect-linkedin/ in the Skeptic's run). Notes are asides to the
// reader's eye, not page regions, so they are `role="note"`: no landmark at all. Rendered with the real component, not read as source.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Blocks } from "~/components/docs/blocks";
import { DOCS } from "~/lib/docs/content";
import type { Block } from "~/lib/docs/types";

const render = (blocks: Block[]) => renderToStaticMarkup(<Blocks blocks={blocks} />);
const notesOf = (blocks: Block[]) => blocks.filter((b): b is Extract<Block, { t: "note" }> => b.t === "note");

describe("S-277 L4: docs notes are role=note, never a landmark", () => {
  it("renders every note of every page as role=note and never as <aside> or role=complementary", () => {
    let notes = 0;
    for (const [slug, page] of Object.entries(DOCS)) {
      const html = render(page.blocks);
      const n = notesOf(page.blocks).length;
      notes += n;
      expect(html.match(/role="note"/g)?.length ?? 0, `${slug}: one role=note per note`).toBe(n);
      expect(html, `${slug}: no <aside>`).not.toMatch(/<aside\b/);
      expect(html, `${slug}: no complementary role`).not.toMatch(/role="complementary"/);
    }
    expect(notes, "not vacuous: the pages have many notes").toBeGreaterThan(8);
  });

  it("each note still shows its label, title and text", () => {
    const html = render([{ t: "note", tone: "careful", title: "A title here", text: "The text of the note." }]);
    expect(html).toContain("Careful");
    expect(html).toContain("A title here");
    expect(html).toContain("The text of the note.");
    expect(html).toContain('role="note"');
  });

  it("no two notes on one page share a title (so a name for them stays unique if one is ever added)", () => {
    for (const [slug, page] of Object.entries(DOCS)) {
      const titles = notesOf(page.blocks).map((b) => b.title);
      expect(new Set(titles).size, `${slug}: ${titles.join(" | ")}`).toBe(titles.length);
    }
  });
});
