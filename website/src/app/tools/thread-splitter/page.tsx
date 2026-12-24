import type { Metadata } from "next";
import { ToolPage } from "~/components/tools/tool-page";
import { ThreadTool } from "~/components/tools/thread-tool";
import { SITE_ORIGIN, withBase } from "~/lib/site";
import { toolPage } from "~/lib/tools/pages";

const page = toolPage("thread-splitter");
const url = `${SITE_ORIGIN}${withBase(page.path)}`;
const image = `${SITE_ORIGIN}${withBase("/og.png")}`;

export const metadata: Metadata = {
  title: page.title,
  description: page.description,
  alternates: { canonical: url },
  openGraph: { title: page.title, description: page.description, type: "website", url, siteName: "Spectravo", images: [{ url: image, width: 1200, height: 630, alt: "Spectravo" }] },
  twitter: { card: "summary_large_image", title: page.title, description: page.description, images: [image] },
};

export default function ThreadSplitterPage() {
  return (
    <ToolPage slug={page.slug} h1={page.h1} lead="Paste a long text and get posts that each fit. Then fix them by hand: edit, merge, split at the cursor and reorder, with a live count on every post. Nothing is posted and nothing leaves this page.">
      <ThreadTool counterHref={withBase(toolPage("character-counter").path)} />
    </ToolPage>
  );
}
