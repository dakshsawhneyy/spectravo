import type { Metadata } from "next";
import { ToolPage } from "~/components/tools/tool-page";
import { CounterTool } from "~/components/tools/counter-tool";
import { SITE_ORIGIN, withBase } from "~/lib/site";
import { toolPage } from "~/lib/tools/pages";

const page = toolPage("character-counter");
const url = `${SITE_ORIGIN}${withBase(page.path)}`;
const image = `${SITE_ORIGIN}${withBase("/og.png")}`;

export const metadata: Metadata = {
  title: page.title,
  description: page.description,
  alternates: { canonical: url },
  openGraph: { title: page.title, description: page.description, type: "website", url, siteName: "Spectravo", images: [{ url: image, width: 1200, height: 630, alt: "Spectravo" }] },
  twitter: { card: "summary_large_image", title: page.title, description: page.description, images: [image] },
};

export default function CharacterCounterPage() {
  return (
    <ToolPage slug={page.slug} h1={page.h1} lead="Write your post once. See how each platform counts it and which ones it stops fitting. Nothing you type leaves this page.">
      <CounterTool />
    </ToolPage>
  );
}
