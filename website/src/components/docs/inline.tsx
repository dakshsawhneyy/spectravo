import type { ReactNode } from "react";
import { REPO_URL, withBase } from "~/lib/site";
import { parseInline } from "~/lib/docs/inline";
import { repoPathOf } from "~/lib/docs/links";

/** Where a link written in a docs sentence really points (see src/lib/docs/inline.ts). */
export function hrefFor(href: string): { href: string; outside: boolean } {
  if (href.startsWith("repo:")) return { href: `${REPO_URL}/blob/main/${repoPathOf(href)}`, outside: true };
  if (href.startsWith("/#")) return { href: `${withBase("/")}${href.slice(1)}`, outside: false };
  if (href.startsWith("/")) return { href: withBase(href), outside: false };
  return { href, outside: true };
}

/** One docs sentence: `code`, **bold** and [links](...) drawn as elements. Server component: it adds the base path. */
export function Inline({ text }: { text: string }): ReactNode {
  return parseInline(text).map((t, i) => {
    if (t.kind === "text") return t.text;
    if (t.kind === "code") {
      return (
        <code key={i} className="rounded-md bg-subtle px-1.5 py-0.5 font-mono text-[0.9em] break-words text-fg">
          {t.text}
        </code>
      );
    }
    if (t.kind === "strong") return <strong key={i} className="font-semibold text-fg">{t.text}</strong>;
    const to = hrefFor(t.href);
    return (
      <a key={i} href={to.href} className="link" {...(to.outside ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
        {t.text}
      </a>
    );
  });
}
