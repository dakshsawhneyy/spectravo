import type { ReactNode } from "react";
import { Footer } from "~/components/footer";
import { Header } from "~/components/header";
import { PLATFORMS as SITE_PLATFORMS, repoFile, withBase } from "~/lib/site";
import { TOOL_PAGE_POLICY } from "~/lib/tools/privacy";
import { asOfText, dayText, ofN, whole } from "~/lib/record/format.mjs";
import { CAUSE_TEXT, CLASS_NAMES, latestChecks } from "~/lib/record/incidents.mjs";
import { labelOf, MARK_LEGEND, markLetter } from "~/lib/record/labels.mjs";
import { assertRecordOk, RECORD_DATA, type Incident, type LedgerLine, type RecordData } from "~/lib/record/record-data";
import { BOXES, boxOf, PLATFORM_NAMES, summarize } from "~/lib/record/summary.mjs";

const PLATFORM_ORDER = ["bluesky", "linkedin", "x"] as const;
type Summary = ReturnType<typeof summarize>;

/** Where Spectravo's own words say each platform stands today (src/lib/site.ts PLATFORMS: one list for the whole site). */
const platformStateText = () => {
  const names = (state: string) => SITE_PLATFORMS.filter((p) => p.state === state && p.id in PLATFORM_NAMES).map((p) => PLATFORM_NAMES[p.id as keyof typeof PLATFORM_NAMES] ?? "X");
  const join = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs[0]);
  const live = names("live");
  const wip = names("wip");
  return [live.length ? `${join(live)} ${live.length > 1 ? "work" : "works"} today.` : "", wip.length ? `${join(wip)} ${wip.length > 1 ? "are" : "is"} in progress.` : ""].filter(Boolean).join(" ");
};

function Box({ id, label, n, children }: { id: string; label: string; n: number; children?: ReactNode }) {
  return (
    <li data-record-box={id} data-n={n} className="rounded-2xl bg-surface p-4 shadow-[var(--sh-ring)]">
      <p className="text-[2.4rem] font-semibold leading-none tabular-nums">{whole(n)}</p>
      <p className="mt-2 text-[15px] font-medium">{label}</p>
      {children ? <p className="mt-1 text-[13px] leading-snug text-muted">{children}</p> : null}
    </li>
  );
}

function boxNote(id: string, s: Summary["platforms"][string] | Summary): ReactNode {
  if (id === "sent") {
    const parts: string[] = [];
    if (s.confirmedByMe > 0) parts.push(`${whole(s.confirmedByMe)} confirmed by me`);
    if (s.removedByMe > 0) parts.push(`${whole(s.removedByMe)} removed by me later`);
    return parts.length ? `(${parts.join(", ")})` : null;
  }
  if (id === "did_not_go_out") return s.boxes.did_not_go_out > 0 ? `${whole(s.refused)} refused, ${whole(s.missedNoLook)} missed` : null;
  if (id === "not_seen_may_be_live") return s.boxes.not_seen_may_be_live > 0 ? `${whole(s.notSeenLooked)} not seen when looked for, ${whole(s.missedLook)} missed and then not seen` : null;
  if (id === "cancelled" && s.cancelledWithLook > 0) return `${whole(s.cancelledWithLook)} not seen when looked for: it may be live`;
  return null;
}

/** One sentence of "along the way" with the evidence start of its number (R14): one wording at a time, chosen by the ledger header. */
function evidenceNumber(n: number, from: string | null, why: string): string {
  return from === null ? `at least ${whole(n)} (${why})` : `${whole(n)}, counted from ${dayText(from)}`;
}

function Along({ s, data }: { s: Summary; data: RecordData }) {
  const { along } = s;
  const e = along.notSureEndings;
  const endings: string[] = [];
  if (e.found_live) endings.push(`${whole(e.found_live)} found live`);
  if (e.proven_absent) endings.push(`${whole(e.proven_absent)} not found by Spectravo's lookup`);
  if (e.settled_by_me) endings.push(`${whole(e.settled_by_me)} settled by me`);
  if (e.still_unsure) endings.push(`${whole(e.still_unsure)} still not sure`);
  if (e.ended_not_recorded) endings.push(`${whole(e.ended_not_recorded)} with no recorded ending`);
  const { ledger } = data;
  return (
    <section aria-labelledby="along-title" className="mt-10" data-record-along>
      <h2 id="along-title" className="text-[1.35rem] leading-tight">Along the way</h2>
      <p className="mt-2 max-w-[44rem] text-[15px] leading-relaxed text-muted">
        A post can be in several of these lines, so do not add them up. They are things that happened on the way, kept even after a post recovered.
      </p>
      <ul className="mt-4 max-w-[44rem] list-disc space-y-1.5 pl-5 text-[15px] leading-relaxed">
        <li data-along="had_failed_try">Had a failed try: {whole(along.hadFailedTry)}</li>
        <li data-along="resent_by_me">Re-sent by me: {whole(along.resentByMe)}</li>
        <li data-along="automatic_or_me">Retried by itself or re-sent by me, the export cannot tell which: {whole(along.automaticOrMe)}</li>
        <li data-along="missed">
          Missed at some point: {evidenceNumber(along.missed, ledger.missedEvidenceFrom, "Spectravo does not yet keep the evidence of a Missed post that I then re-sent, so only a Missed post seen in an export is counted")}
        </li>
        <li data-along="not_sure">
          Not sure at some point: {evidenceNumber(along.notSure, ledger.unsureEvidenceFrom, "Spectravo does not yet keep the evidence of a post it was unsure about and then found, so those are missing")}
          {along.notSure > 0 && endings.length > 0 ? ` (${endings.join(", ")})` : ""}
        </li>
        <li data-along="held">Held because a login ended: {whole(along.held)}</li>
        <li data-along="double_possible">A double post was possible (a look or a re-send came after a post that might be live): {whole(along.doubleCandidates)}</li>
      </ul>
    </section>
  );
}

function PlatformTable({ s, data }: { s: Summary; data: RecordData }) {
  const looks = latestChecks(data.checks);
  return (
    <section aria-labelledby="platform-title" className="mt-10" data-record-platforms>
      <h2 id="platform-title" className="text-[1.35rem] leading-tight">By platform</h2>
      <div className="mt-4 overflow-x-auto" role="region" aria-label="Platform numbers table, scrolls sideways on a narrow screen" tabIndex={0}>
        <table className="w-full min-w-[40rem] border-collapse text-left text-[14px]">
          <caption className="pb-2 text-left text-[13px] text-muted">Every box has its own column. Each row adds up to its number of platform posts.</caption>
          <thead>
            <tr className="border-b border-line-strong">
              <th scope="col" className="py-2 pr-3 font-medium">Platform</th>
              <th scope="col" className="py-2 pr-3 font-medium">Platform posts</th>
              {BOXES.map((b) => (
                <th key={b.id} scope="col" className="py-2 pr-3 font-medium">{b.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {PLATFORM_ORDER.map((p) => {
              const ps = s.platforms[p];
              return (
                <tr key={p} data-record-platform={p} data-n={ps.n} className="border-b border-line align-top">
                  <th scope="row" className="py-2 pr-3 font-medium">{PLATFORM_NAMES[p]}</th>
                  {ps.n === 0 ? (
                    <td colSpan={BOXES.length + 1} className="py-2 pr-3 text-muted">No posts yet.</td>
                  ) : (
                    <>
                      <td className="py-2 pr-3 tabular-nums">{whole(ps.n)}</td>
                      {BOXES.map((b) => (
                        <td key={b.id} data-record-box={b.id} data-n={ps.boxes[b.id]} className="py-2 pr-3 tabular-nums">{whole(ps.boxes[b.id])}</td>
                      ))}
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <h3 className="mt-6 text-[1.05rem] leading-tight">How each number is known</h3>
      <ul className="mt-2 max-w-[44rem] list-disc space-y-1.5 pl-5 text-[15px] leading-relaxed">
        <li data-how="bluesky">
          Bluesky: {s.platforms.bluesky.n === 0 ? "No posts yet. " : ""}Spectravo looks a post up on Bluesky when the answer was unclear.
        </li>
        <li data-how="linkedin">
          LinkedIn: {s.platforms.linkedin.n === 0 ? "No posts yet. " : ""}
          {"\"Sent\" means LinkedIn answered \"created\". LinkedIn posts cannot be read back, so Spectravo cannot check them later, and when it is unsure a person has to look."}
        </li>
        <li data-how="x">X: {s.platforms.x.n === 0 ? "No posts yet." : "X posts cannot be looked up by Spectravo."}</li>
      </ul>
      <h3 className="mt-6 text-[1.05rem] leading-tight">Double posts, per platform</h3>
      <p className="mt-2 max-w-[44rem] text-[15px] leading-relaxed text-muted">
        The app&apos;s own database cannot show a double post (it only knows what Spectravo sent), so this is a look at the platform itself, counted by hand, with its own number of posts.
      </p>
      <ul className="mt-3 max-w-[44rem] list-disc space-y-1.5 pl-5 text-[15px] leading-relaxed" data-record-doubles>
        {PLATFORM_ORDER.map((p) => {
          const c = looks[p];
          return (
            <li key={p} data-double={p}>
              {PLATFORM_NAMES[p]}:{" "}
              {c === null
                ? "not checked yet."
                : c.result === "none_found"
                  ? `none found in ${whole(c.n)}, looked at by me on ${dayText(c.date)} (posts from ${dayText(c.windowFrom)} to ${dayText(c.windowTo)}). That does not mean it cannot happen.`
                  : `a double post was found: see the incident ${c.incident}.`}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const markClass: Record<string, string> = {
  S: "bg-accent-soft text-accent-text",
  T: "bg-accent-soft text-accent-text",
  N: "bg-fail-soft text-fg",
  L: "bg-warn-soft text-fg",
  "?": "bg-warn-soft text-fg",
  W: "bg-idle-soft text-fg",
  C: "bg-idle-soft text-fg",
};

function lineText(l: LedgerLine, testing: boolean): string {
  const lab = labelOf(l);
  return `${PLATFORM_NAMES[l.platform]}, ${dayText(l.day)}: ${lab.headline}${lab.second ? `, ${lab.second}` : ""}${testing ? ", made while testing" : ""}`;
}

function Strip({ data }: { data: RecordData }) {
  const lines = [...data.ledger.lines].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.ref < b.ref ? -1 : 1));
  const testing = new Set(data.tags.madeWhileTesting);
  const writeUp = new Map<string, Incident>();
  // a mark points at the NEWEST entry that covers it
  const newestFirst = [...data.incidents.entries].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : -1));
  for (const e of newestFirst) for (const r of e.refs) if (!writeUp.has(r)) writeUp.set(r, e);
  return (
    <section aria-labelledby="strip-title" className="mt-10" data-record-strip>
      <h2 id="strip-title" className="text-[1.35rem] leading-tight">Every post, one mark each</h2>
      <p className="mt-2 max-w-[44rem] text-[15px] leading-relaxed text-muted">
        One mark for each platform post, oldest first. Each mark is a letter, not only a colour. A dot means the post has a write-up under &quot;Incidents we know about&quot;.
      </p>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-[13px]" data-record-legend aria-label="What each letter means">
        {MARK_LEGEND.map(([l, t]) => (
          <li key={l} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={`inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1 text-[12px] font-semibold shadow-[var(--sh-ring)] ${markClass[l]}`}>{l}</span>
            <span>{l === "?" ? "Question mark: " : `${l}: `}{t}</span>
          </li>
        ))}
      </ul>
      {lines.length === 0 ? (
        <p className="mt-4 text-[15px] text-muted">No posts recorded yet, so there are no marks.</p>
      ) : (
        PLATFORM_ORDER.map((p) => {
          const mine = lines.filter((l) => l.platform === p);
          return (
            <div key={p} className="mt-4">
              <h3 className="text-[1.05rem] leading-tight">{PLATFORM_NAMES[p]}</h3>
              {mine.length === 0 ? (
                <p className="mt-1 text-[14px] text-muted">No posts yet.</p>
              ) : (
                <ol className="mt-2 flex flex-wrap gap-1.5" aria-label={`${PLATFORM_NAMES[p]} platform posts, oldest first`}>
                  {mine.map((l) => {
                    const letter = markLetter(l);
                    const inc = writeUp.get(l.ref);
                    const body = (
                      <>
                        <span aria-hidden="true">{letter}</span>
                        {inc ? <span aria-hidden="true" className="ml-0.5">•</span> : null}
                        <span className="sr-only">{lineText(l, testing.has(l.ref))}{inc ? `. Has a write-up: ${inc.title}` : ""}</span>
                      </>
                    );
                    const cls = `inline-flex h-8 min-w-8 items-center justify-center rounded-lg px-1.5 text-[13px] font-semibold shadow-[var(--sh-ring)] ${markClass[letter]}`;
                    return (
                      <li key={l.ref} data-mark={letter}>
                        {inc ? (
                          <a href={`#incident-${inc.id}`} className={cls}>{body}</a>
                        ) : (
                          <span className={cls}>{body}</span>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </div>
          );
        })
      )}
      <details className="mt-5">
        <summary className="cursor-pointer py-1 text-[15px] font-medium">The same list as a table</summary>
        <div className="mt-2 overflow-x-auto" role="region" aria-label="Every platform post as a table, scrolls sideways on a narrow screen" tabIndex={0}>
          <table className="w-full min-w-[34rem] border-collapse text-left text-[14px]">
            <caption className="pb-2 text-left text-[13px] text-muted">All platform posts, oldest first.</caption>
            <thead>
              <tr className="border-b border-line-strong">
                <th scope="col" className="py-2 pr-3 font-medium">Day</th>
                <th scope="col" className="py-2 pr-3 font-medium">Platform</th>
                <th scope="col" className="py-2 pr-3 font-medium">Where it stands</th>
                <th scope="col" className="py-2 pr-3 font-medium">Detail</th>
                <th scope="col" className="py-2 pr-3 font-medium">Link</th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 ? (
                <tr><td colSpan={5} className="py-2 text-muted">No posts recorded yet.</td></tr>
              ) : (
                lines.map((l) => {
                  const lab = labelOf(l);
                  const inc = writeUp.get(l.ref);
                  return (
                    <tr key={l.ref} className="border-b border-line align-top">
                      <td className="py-2 pr-3">{dayText(l.day)}</td>
                      <td className="py-2 pr-3">{PLATFORM_NAMES[l.platform]}</td>
                      <td className="py-2 pr-3">{BOXES.find((b) => b.id === boxOf(l))?.label}</td>
                      <td className="py-2 pr-3">
                        {lab.headline}
                        {lab.second ? `, ${lab.second}` : ""}
                        {testing.has(l.ref) ? ". Made while testing." : ""}
                        {l.goneFromApp ? " No longer in the app (kept here)." : ""}
                        {inc ? <> <a className="link" href={`#incident-${inc.id}`}>Write-up</a></> : null}
                      </td>
                      <td className="py-2 pr-3">
                        {l.link ? (
                          <a className="link" href={l.link} target="_blank" rel="noopener noreferrer">Open the post</a>
                        ) : (
                          "none"
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

function Incidents({ data }: { data: RecordData }) {
  const entries = [...data.incidents.entries].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : -1));
  return (
    <section aria-labelledby="incidents-title" className="mt-10" data-record-incidents>
      <h2 id="incidents-title" className="text-[1.35rem] leading-tight">Incidents we know about</h2>
      <p className="mt-2 max-w-[44rem] text-[15px] leading-relaxed text-muted">
        Each entry is written by hand, and every post with a flag has one: the build stops otherwise. This list does not catch what the database cannot see, such as the app being down while nothing was due, or a double post on LinkedIn between my looks.
      </p>
      {entries.length === 0 ? (
        <p className="mt-4 text-[15px]" data-record-no-incidents>No incident entries yet.</p>
      ) : (
        <ol className="mt-4 space-y-4">
          {entries.map((e) => (
            <li key={e.id}>
              <article id={`incident-${e.id}`} className="rounded-2xl bg-surface p-4 shadow-[var(--sh-ring)]">
                <p className="text-[13px] text-muted">
                  <span className="font-semibold text-fg">{e.severity}</span> · {dayText(e.date)} · cause: {CAUSE_TEXT[e.cause]} · {CLASS_NAMES[e.class]} · {e.status}
                </p>
                <h3 className="mt-1 text-[1.05rem] leading-snug">{e.title}</h3>
                <dl className="mt-2 space-y-1.5 text-[15px] leading-relaxed">
                  <div><dt className="inline font-medium">What happened: </dt><dd className="inline">{e.whatHappened}</dd></div>
                  <div><dt className="inline font-medium">What you would have seen: </dt><dd className="inline">{e.whatYouWouldHaveSeen}</dd></div>
                  <div><dt className="inline font-medium">What changed: </dt><dd className="inline">{e.whatChanged}</dd></div>
                </dl>
                <p className="mt-2 text-[14px]">
                  Evidence:{" "}
                  {e.evidence.map((ev, i) => (
                    <span key={ev.href}>
                      {i > 0 ? ", " : ""}
                      <a className="link" href={ev.href} target="_blank" rel="noopener noreferrer">{ev.label}</a>
                    </span>
                  ))}
                  . Covers {whole(e.refs.length)} platform post{e.refs.length === 1 ? "" : "s"}.
                </p>
              </article>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

const WORDS: [string, string][] = [
  ["Sent", "Spectravo's own status for the post is Live, or I looked at the platform and pressed \"It is live\"."],
  ["Did not go out", "It was refused, by the platform or by Spectravo before it sent anything (for example when the connection was gone), or it was due and Spectravo did not send it in time. Nothing was posted."],
  ["Not seen, may be live", "A lookup by Spectravo, or a look by me, did not find it, or the platform said it may already be live. It may still show up. Also a Missed post that was looked for in the same way."],
  ["Not sure right now", "The platform has not given a clear answer yet."],
  ["Waiting", "Still scheduled, retrying, being sent or paused. Not an outcome yet."],
  ["Cancelled by me", "I cancelled it. Shown so nothing is quietly dropped."],
];

function Method({ data }: { data: RecordData }) {
  return (
    <section aria-labelledby="method-title" className="mt-10" data-record-method>
      <h2 id="method-title" className="text-[1.35rem] leading-tight">How these numbers are made</h2>
      <ol className="mt-3 max-w-[44rem] list-decimal space-y-2 pl-5 text-[15px] leading-relaxed">
        <li>
          Where they come from: the export my own Spectravo makes. I save it outside the project folder and run a small script on my own computer. It only reads that file and adds one line for each platform post to a ledger file. The page is built from the ledger, so the counts are not typed into it. Two things are typed by hand: the incident entries and the double-post looks (each with its own number of posts).
        </li>
        <li>What the words mean:
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {WORDS.map(([w, t]) => (
              <li key={w}><span className="font-medium">{w}.</span> {t}</li>
            ))}
          </ul>
        </li>
        <li>What is left out: post text, drafts, account names (except my public handle, which is part of the address of each sent post&apos;s link), error sentences, tokens and the times of posts that were not sent. Drafts, and platforms with no connected account, are not counted. One post sent to three platforms counts as three platform posts.</li>
        <li>
          What you can read: the{" "}
          <a className="link" href={repoFile("website/src/data/record-ledger.json")} target="_blank" rel="noopener noreferrer">ledger</a>, the{" "}
          <a className="link" href={repoFile("website/scripts/make-record.mjs")} target="_blank" rel="noopener noreferrer">script</a>, the{" "}
          <a className="link" href={repoFile("website/src/data/incidents.json")} target="_blank" rel="noopener noreferrer">incident file</a> and the{" "}
          <a className="link" href={repoFile("website/src/lib/record/classify.mjs")} target="_blank" rel="noopener noreferrer">counting rules</a>. Git keeps every change. A link stays in git history even if I later delete the post.
        </li>
        <li>
          What you cannot check: my database. The ledger only grows: before each release, a script and the build compare the saved versions of the ledger along the main line of history, each with the next, and refuse a deleted line, a flag turned off or an attempt record that got shorter. A failure turned into a success without a written reason is refused on every saved version that reached main, merged branches included. The first three are not checked inside a merged branch: a line added and deleted there before the merge is not seen. They cannot tell a made-up line from a real one; only a recount from the export can. A check also looks for a raw export in the project folder before each commit; it detects a mistake, it does not prevent every one.
        </li>
      </ol>
      <p className="mt-3 max-w-[44rem] text-[14px] leading-relaxed text-muted" data-record-evidence-from>
        {data.ledger.missedEvidenceFrom === null && data.ledger.unsureEvidenceFrom === null
          ? "Two numbers say \"at least\" because the app does not yet keep the evidence of a post it was unsure about and then found, or of a Missed post that I re-sent. When it does, the page will show the date the counting starts."
          : `Counted from: missed posts ${data.ledger.missedEvidenceFrom === null ? "not yet" : dayText(data.ledger.missedEvidenceFrom)}; posts that were not sure ${data.ledger.unsureEvidenceFrom === null ? "not yet" : dayText(data.ledger.unsureEvidenceFrom)}.`}
      </p>
    </section>
  );
}

function NotThis() {
  return (
    <section aria-labelledby="not-title" className="mt-10" data-record-not>
      <h2 id="not-title" className="text-[1.35rem] leading-tight">What this is not</h2>
      <p className="mt-2 max-w-[44rem] text-[15px] leading-relaxed">
        One person, small numbers. It is not a promise about your installation, and it does not compare Spectravo with any other tool. It is not live: I update it by hand, and the date at the top is the day the numbers were taken. {platformStateText()}
      </p>
    </section>
  );
}

/** The content of the page: a pure function of the data it is given (the tests give it other ledgers, R1). */
export function ReportCardBody({ data }: { data: RecordData }) {
  const s = summarize(data.ledger);
  const { ledger } = data;
  const empty = s.n === 0;
  return (
    <div data-record-total={s.n}>
      <p className="eyebrow">Report card</p>
      <h1 className="mt-3 max-w-[22ch] text-[clamp(2rem,5.2vw,3.4rem)] leading-[1.04]">The record of my own Spectravo</h1>
      <p className="lead mt-4 max-w-[40rem]">
        This is the record of my own Spectravo, posting my own posts. Nothing is rounded.{" "}
        {ledger.asOf === null ? "Not updated yet: no export has been run." : `Last updated ${asOfText(ledger.asOf)}.`}
        {s.recordStart ? ` Counting from ${dayText(s.recordStart)}.` : ""}
      </p>
      {empty ? (
        <p data-record-empty className="mt-5 max-w-[40rem] rounded-2xl bg-subtle p-4 text-[15px] leading-relaxed">
          No posts recorded yet. Every number below is counted from the ledger, and the ledger has no posts, so each one is 0.
        </p>
      ) : null}
      <section aria-labelledby="stand-title" className="mt-8">
        <h2 id="stand-title" className="text-[1.35rem] leading-tight">
          Where my {whole(s.n)} platform {s.n === 1 ? "post stands" : "posts stand"} now
        </h2>
        <p className="mt-2 text-[14px] text-muted">These six add up to {whole(s.n)}. Each platform post is in exactly one box.</p>
        <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3" data-record-boxes>
          {BOXES.map((b) => (
            <Box key={b.id} id={b.id} label={b.label} n={s.boxes[b.id]}>
              {boxNote(b.id, s)}
            </Box>
          ))}
        </ul>
        <p className="mt-3 text-[15px] tabular-nums" data-record-sum>
          {BOXES.map((b) => whole(s.boxes[b.id])).join(" + ")} = {whole(s.n)}
        </p>
        {s.boxes.sent > 0 ? <p className="mt-1 text-[14px] text-muted">{ofN(s.boxes.sent, s.n)} platform posts are sent.</p> : null}
      </section>
      <Along s={s} data={data} />
      <PlatformTable s={s} data={data} />
      <Strip data={data} />
      <Incidents data={data} />
      <Method data={data} />
      <NotThis />
    </div>
  );
}

/** The whole page: the site's header and footer, one H1, the content. The same browser policy as the tool and docs pages (no form, nothing to another site). */
export function ReportCardPage({ data = RECORD_DATA }: { data?: RecordData }) {
  assertRecordOk(data);
  const home = withBase("/");
  return (
    <>
      <meta httpEquiv="Content-Security-Policy" content={TOOL_PAGE_POLICY} />
      <Header home={home} />
      <main id="main" className="overflow-x-clip">
        <div className="wrap pb-16 pt-10 sm:pt-14">
          <div className="max-w-[56rem]">
            <ReportCardBody data={data} />
          </div>
        </div>
      </main>
      <Footer home={home} />
    </>
  );
}
