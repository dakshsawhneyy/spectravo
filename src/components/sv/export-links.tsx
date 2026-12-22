// The ways in to the data export (GET /api/export, M6 S-146): where a person finds "download my data".
// Two places, neither of them /settings (Settings holds only time zone, alerts and accounts):
//   * ExportFooterLinks: two plain links in the footer of every signed-in page (src/components/sv/sv-shell.tsx);
//   * ExportCard: the full list (everything, spreadsheet, and the three other spreadsheets), at the bottom of /week.
// Plain <a> links, no script: the answer is a file (Content-Disposition: attachment), so the browser downloads it and stays on the page.
// What is in the files, and what never is: docs/export.md.

export type ExportLink = { key: string; href: string; text: string; note: string };

export const EXPORT_JSON: ExportLink = { key: "json", href: "/api/export?format=json", text: "Download everything (JSON)", note: "Every post, each platform's text, status, times, links and each try to send." };
export const EXPORT_CSV: ExportLink = { key: "csv", href: "/api/export?format=csv", text: "Download as a spreadsheet (CSV)", note: "One line per platform of each post." };
export const EXPORT_MORE: readonly ExportLink[] = [
  { key: "schedule", href: "/api/export?format=csv&table=schedule", text: "Schedule only (CSV)", note: "What is scheduled, and when." },
  { key: "attempts", href: "/api/export?format=csv&table=attempts", text: "Every try to send (CSV)", note: "One line per try, with what went wrong." },
  { key: "accounts", href: "/api/export?format=csv&table=accounts", text: "Connected accounts (CSV)", note: "Account names and status only." },
];

/** Id of the card on /week; the footer link and the "more lines than fit" sentence point at it. */
export const EXPORT_CARD_ID = "export";

export function ExportFooterLinks() {
  return (
    <p className="foot-data" data-testid="export-footer">
      Your data:{" "}
      <a className="link-btn" href={EXPORT_JSON.href} download data-testid="footer-download-json">Download everything (JSON)</a>
      {" · "}
      <a className="link-btn" href={EXPORT_CSV.href} download data-testid="footer-download-csv">Spreadsheet (CSV)</a>
      {" · "}
      <a className="link-btn" href={`/week#${EXPORT_CARD_ID}`}>More ways to download</a>
    </p>
  );
}

export function ExportCard() {
  return (
    <section className="card pad stack-gap wk-export" id={EXPORT_CARD_ID} aria-labelledby="exportH" data-testid="week-export">
      <div className="stack-gap">
        <h2 className="sec" id="exportH">Take your data with you</h2>
        <p className="sec-sub">Everything you wrote and everything Spectravo did with it. No logins, passwords or keys are ever in a download.</p>
      </div>
      <div className="dl-row">
        <a className="btn btn-primary" href={EXPORT_JSON.href} download data-testid="download-json">{EXPORT_JSON.text}</a>
        <a className="btn btn-ghost" href={EXPORT_CSV.href} download data-testid="download-csv">{EXPORT_CSV.text}</a>
      </div>
      <p className="note-line">The JSON file holds {EXPORT_JSON.note.charAt(0).toLowerCase()}{EXPORT_JSON.note.slice(1)} The spreadsheet has one line per platform of each post. More spreadsheets:</p>
      <ul className="dl-more">
        {EXPORT_MORE.map((l) => (
          <li key={l.key}>
            <a className="link-btn" href={l.href} download data-testid={`download-${l.key}`}>{l.text}</a> <span className="note-line">{l.note}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
