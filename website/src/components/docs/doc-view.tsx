import type { Metadata } from "next";
import { Blocks } from "~/components/docs/blocks";
import { DocPage } from "~/components/docs/doc-page";
import { DOCS, DOCS_FRONT } from "~/lib/docs/content";
import { DOCS_HOME, docPageInfo } from "~/lib/docs/pages";
import type { DocSlug } from "~/lib/docs/types";
import { SITE_ORIGIN, withBase } from "~/lib/site";

type Info = { path: string; title: string; description: string };

/** <title>, description, canonical and the share cards of a docs page, built the same way as the tool pages'. */
export function docMetadata(info: Info): Metadata {
  const url = `${SITE_ORIGIN}${withBase(info.path)}`;
  const image = `${SITE_ORIGIN}${withBase("/og.png")}`;
  return {
    title: info.title,
    description: info.description,
    alternates: { canonical: url },
    openGraph: { title: info.title, description: info.description, type: "website", url, siteName: "Spectravo", images: [{ url: image, width: 1200, height: 630, alt: "Spectravo" }] },
    twitter: { card: "summary_large_image", title: info.title, description: info.description, images: [image] },
  };
}

export const metadataFor = (slug: DocSlug): Metadata => docMetadata(docPageInfo(slug));
export const docsHomeMetadata = (): Metadata => docMetadata(DOCS_HOME);

export function DocView({ slug }: { slug: DocSlug }) {
  const page = DOCS[slug];
  return (
    <DocPage current={page.path} h1={page.h1} lead={page.lead}>
      <Blocks blocks={page.blocks} />
    </DocPage>
  );
}

export function DocsFrontView() {
  return (
    <DocPage current={DOCS_HOME.path} h1={DOCS_HOME.h1} lead={DOCS_FRONT.lead}>
      <Blocks blocks={DOCS_FRONT.blocks} />
    </DocPage>
  );
}
