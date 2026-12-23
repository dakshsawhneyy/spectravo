import { AVAILABILITY_LABEL, PLATFORMS } from "../../site";
import { DOCS_WRITTEN_AGAINST } from "../app-facts";
import { DOC_PAGES, DOCS_HOME } from "../pages";
import type { Block, DocPage, DocSlug } from "../types";
import { CONNECT_BLUESKY } from "./connect-bluesky";
import { CONNECT_LINKEDIN } from "./connect-linkedin";
import { CONNECT_X } from "./connect-x";
import { INSTALL } from "./install";
import { TROUBLESHOOTING } from "./troubleshooting";
import { WHERE_TO_RUN } from "./where-to-run";

export const DOCS: Record<DocSlug, DocPage> = {
  install: INSTALL,
  "where-to-run": WHERE_TO_RUN,
  "connect-bluesky": CONNECT_BLUESKY,
  "connect-linkedin": CONNECT_LINKEDIN,
  "connect-x": CONNECT_X,
  troubleshooting: TROUBLESHOOTING,
};

const NAMES: Record<string, string> = { bluesky: "Bluesky", linkedin: "LinkedIn", x: "X" };

const SAYS: Record<string, string> = {
  bluesky: "",
  linkedin: " (you can connect it; no real post is on record yet)",
  x: " (cannot post yet)",
};

/** The docs front page. The status table is built from the site's own list (src/lib/site.ts), so it can never disagree with the front page. */
export const DOCS_FRONT: { lead: string; blocks: Block[] } = {
  lead: "Spectravo is free, open-source software that you run yourself. These pages say how to install it, where to run it, and how to connect each platform. They say what has been run and what has not.",
  blocks: [
    { t: "h2", id: "today", text: "What works today" },
    {
      t: "table",
      head: ["Platform", "Status"],
      rows: PLATFORMS.filter((p) => p.id in NAMES).map((p) => [NAMES[p.id], `${AVAILABILITY_LABEL[p.state]}${SAYS[p.id]}`]),
    },
    { t: "p", text: "Spectravo is self-hosted only: you run it on your own computer or server. There is no hosted version." },
    { t: "h2", id: "pages", text: "The pages" },
    { t: "list", items: DOC_PAGES.map((p) => `[${p.linkText}](${p.path}): ${p.summary}`) },
    {
      t: "note",
      tone: "today",
      title: "How these pages were checked",
      text: `They were written against Spectravo's code on the ${DOCS_WRITTEN_AGAINST.branch} branch at commit ${DOCS_WRITTEN_AGAINST.commit} (${DOCS_WRITTEN_AGAINST.date}). Every sentence quoted from the app is tested against the app's own files. Where something was not run, the page says **Untested**.`,
    },
  ],
};

export { DOCS_HOME };
