import Link from "next/link";
import { redirect } from "next/navigation";
import { AccountCard } from "@/components/analytics/account-card";
import { EmptyState, LinkedInCard } from "@/components/analytics/linkedin-card";
import { CostLine, HowWeCount, RangeBar, Tiles } from "@/components/analytics/tiles";
import { Buddy } from "@/components/sv/art";
import { SvShell, whoIs } from "@/components/sv/sv-shell";
import { getCurrentUser } from "@/lib/auth";
import { cardState, LATE_AFTER_MS, unreadableNextOf } from "@/lib/analytics/card-state";
import { READ_PLATFORMS, TOTAL_MONTH_CAP_MICRO_USD, VIEW_PLATFORMS } from "@/lib/analytics/config";
import { agoText, dayText, nameOf, PAGE, stateLine } from "@/lib/analytics/lines";
import { loadAnalytics } from "@/lib/analytics/load";
import { parseChoice } from "@/lib/analytics/ranges";
import { computeCards, computeTotals, windowOf } from "@/lib/analytics/totals";
import { nextUtcMonth, utcDay } from "@/lib/analytics/utc";
import { getPool } from "@/lib/db";
import { isValidTimeZone } from "@/lib/schedule-time";
import "@/app/sv/sv-analytics.css";

export const dynamic = "force-dynamic";

type Query = { range?: string | string[]; net?: string | string[] };

// /analytics (S-299 R6; design 0 to 6): one read-only page built ONLY from our own database. It never calls a platform and never spends anything (the worker reads the
// platforms; src/repo-safety/analytics-boundary.test.ts walks this file's imports and finds no provider). Four tiles, one card per X or Bluesky account, one LinkedIn card
// that says honestly it does not share this. A number a platform did not give is never a 0: it is the words "Not given by ...", or it is counted in a "from 12 of 14
// posts" line. No Refresh button in this version.
export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<Query> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const { days, network } = parseChoice(await searchParams);

  const u = await getPool().query("select display_name, timezone from users where id = $1 and workspace_id = $2", [user.userId, user.workspaceId]);
  const stored = (u.rows[0]?.timezone as string | undefined) ?? "UTC";
  const timeZone = isValidTimeZone(stored) ? stored : "UTC";
  const who = whoIs(user.email, (u.rows[0]?.display_name as string | null) ?? null);

  const now = new Date();
  const data = await loadAnalytics(getPool(), user.workspaceId, now);
  const input = { now, days, network, posts: data.posts, accounts: data.accounts, readPlatforms: READ_PLATFORMS, viewPlatforms: VIEW_PLATFORMS };
  const hasAccounts = data.accounts.length > 0;
  const linkedin = data.conns.find((c) => c.platform === "linkedin") ?? null;

  if (!hasAccounts) {
    return (
      <SvShell active="analytics" user={who}>
        <Hero art="unsure" />
        <EmptyState />
        {linkedin ? <div style={{ marginTop: 20 }}><LinkedInCard label={linkedin.label} /></div> : null}
      </SvShell>
    );
  }

  const totals = computeTotals(input);
  const cards = computeCards(input);
  const metaOf = new Map(data.conns.map((c) => [c.id, c]));
  const monthResetAt = nextUtcMonth(now);
  // [S-305 M1] who the tiles name when a counted post is no longer shown: the one network of the selected accounts, else "the network"
  const shownNetworks = [...new Set(cards.map((c) => c.platform))];
  const tileFrom = shownNetworks.length === 1 ? nameOf(shownNetworks[0]) : "the network";
  const windowStartDay = utcDay(windowOf(now, days).start);

  const states = cards.map((c) => {
    const m = metaOf.get(c.connectionId)!;
    const state = cardState({
      platform: c.platform as "bluesky" | "x", connectionStatus: m.status, state: m.state, decisive: m.decisive, rejectedStatus: m.rejectedStatus, statusChangedAt: m.updatedAt, now,
      hasAnyNumber: c.followers.now !== null || c.coverage.counted > 0, capReached: false, notRead: !READ_PLATFORMS.includes(c.platform),
    });
    return { card: c, meta: m, state };
  });

  // 6.1: a tile is never read without its warning: the same words once, above the tiles, for every account that is in a state
  const warnings = states
    .filter((s) => s.state.word !== "ok" && s.state.word !== "no_first_read" && s.state.word !== "not_read")
    .map((s) => ({ id: s.card.connectionId, text: `${nameOf(s.card.platform)} (${s.card.label}): ${stateLine(s.state, { name: nameOf(s.card.platform), timeZone, now, monthResetAt }).line ?? ""}` }));

  // "Updated ...": the OLDEST account's last good read, so a tile never says Updated for something older than its oldest account
  const readable = states.filter((s) => READ_PLATFORMS.includes(s.card.platform));
  const oks = readable.map((s) => s.meta.state?.lastOkAt ?? null);
  const unread = oks.some((o) => o === null);
  const oldest = oks.filter((o): o is Date => o !== null).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  const troubled = states.some((s) => s.state.word !== "ok" && s.state.word !== "no_first_read" && s.state.word !== "not_read");
  const stale = troubled || (oldest !== null && now.getTime() - oldest.getTime() > LATE_AFTER_MS);
  const firstDay = cards.flatMap((c) => (c.followers.series[0] ? [c.followers.series[0].day] : [])).sort()[0] ?? null;
  const art = troubled ? "retrying" : "live";

  return (
    <SvShell active="analytics" user={who}>
      <Hero art={art}>
        <p className={`an-fresh${readable.length === 0 || oldest === null ? " idle" : stale ? " stale" : ""}`} data-testid="fresh-line">
          <i aria-hidden="true" />
          <span>
            {oldest ? <><b>Updated {agoText(oldest, now)}</b>{readable.length > 1 ? " (the oldest account)" : ""}</> : <b>No numbers read yet</b>}
            {unread && oldest ? " \u00b7 some accounts have no numbers yet" : ""}
            {firstDay ? ` \u00b7 Counting since ${dayText(firstDay)}` : ""}
          </span>
        </p>
      </Hero>

      <RangeBar days={days} network={network} />

      <section aria-labelledby="an-tot-h">
        <h2 className="sr-only" id="an-tot-h">Totals</h2>
        {warnings.length > 0 ? (
          <ul className="an-warns" aria-label="Accounts with a problem" data-testid="tile-warnings">
            {warnings.map((w) => (
              <li key={w.id} className="an-state">{w.text}</li>
            ))}
          </ul>
        ) : null}
        <Tiles days={days} posts={totals.posts} views={totals.views} interactions={totals.interactions} followers={totals.followers} from={tileFrom} timeZone={timeZone} />
        <HowWeCount />
        <CostLine reads={data.cost.reads} bluesky={data.cost.bluesky} other={data.cost.other} estMicroUsd={data.cost.estMicroUsd} capMicroUsd={TOTAL_MONTH_CAP_MICRO_USD} resetAt={monthResetAt} timeZone={timeZone} />
      </section>

      <section aria-labelledby="an-plat-h">
        <div className="an-sec">
          <h2 id="an-plat-h">Network <em>by network.</em></h2>
          <p>Followers, and the totals for this range, one card for each account.</p>
        </div>
        {cards.length === 0 ? (
          <p className="note-line" data-testid="no-cards">No {network === "x" ? "X" : "Bluesky"} account is connected. <Link href="/settings">Connect one in Settings.</Link></p>
        ) : (
          <ul className="an-grid" data-n={cards.length === 1 ? 1 : cards.length}>
            {states.map(({ card, meta, state }) => (
              <AccountCard key={card.connectionId} card={card} state={state} lastOkAt={meta.state?.lastOkAt ?? null} unreadable={{ posts: unreadableNextOf(meta.state, now), followers: unreadableNextOf(meta.state, now, "followers") }} now={now} timeZone={timeZone} days={days} windowStartDay={windowStartDay} monthResetAt={monthResetAt} />
            ))}
          </ul>
        )}
        {linkedin && network === "all" ? <div style={{ marginTop: 20 }}><LinkedInCard label={linkedin.label} /></div> : null}
      </section>
    </SvShell>
  );
}

function Hero({ art, children }: { art: "live" | "retrying" | "unsure"; children?: React.ReactNode }) {
  return (
    <section className="an-hero" aria-labelledby="an-h1">
      <div className="an-h1box">
        <h1 className="big" id="an-h1">See what <em>worked.</em></h1>
        <Buddy art={art} className="an-hero-bd" />
      </div>
      <div className="an-side">
        <p className="lede">{PAGE.lede}</p>
        {children}
      </div>
    </section>
  );
}

