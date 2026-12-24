// Test support: the report card page as it is built, wrapped in the head a built page has, for the check:export tests. The body is the REAL component
// rendered from a ledger, never typed text, so the fixture cannot drift from the page.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReportCardBody } from "../src/components/record/report-card";
import { RECORD_DATA, type RecordData } from "../src/lib/record/record-data";

export const TEST_ORIGIN = "https://example.github.io";
const CSP = "connect-src &#x27;self&#x27;; img-src &#x27;self&#x27; data:; form-action &#x27;none&#x27;; base-uri &#x27;self&#x27;; object-src &#x27;none&#x27;";

export type PageOver = { head?: string; csp?: string | null; bodyExtra?: string; mutate?: (html: string) => string; title?: string; desc?: string; canonical?: string };

export function recordPageHtml(d: RecordData = RECORD_DATA, over: PageOver = {}): string {
  const body = renderToStaticMarkup(createElement(ReportCardBody, { data: d }));
  const html = `<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width"/><title>${over.title ?? "Report card | Spectravo"}</title><meta name="description" content="${over.desc ?? "A description of the report card page written for this test, long enough to pass."}"/><link rel="canonical" href="${over.canonical ?? `${TEST_ORIGIN}/spectravo/report-card/`}"/>${over.csp === null ? "" : `<meta http-equiv="Content-Security-Policy" content="${over.csp ?? CSP}"/>`}${over.head ?? ""}</head><body><main id="main">${body}${over.bodyExtra ?? ""}</main></body></html>`;
  return over.mutate ? over.mutate(html) : html;
}
