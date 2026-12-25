// The parts of the Analytics page (S-299 R6): range and network bar, the four tiles, the "How we count" fold and the cost line. Server components, no script: a choice
// of range or network is a link (an address), so the page works with scripts off and the choice can be shared. All words come from src/lib/analytics/lines.ts.
import Link from "next/link";
import { hrefFor } from "@/lib/analytics/ranges";
import { NETWORK_LABEL, PAGE, TILE, asOfLines, costLine, followersTileLines, interactionsTileLines, postsTileLines, viewsAsOfLines, viewsTileLines } from "@/lib/analytics/lines";
import { NETWORKS, RANGE_DAYS, type FollowersTile, type InteractionsTile, type Network, type PostsTile, type RangeDays, type ViewsTile } from "@/lib/analytics/totals";

const MARK: Record<Network, string | null> = { all: null, bluesky: "bluesky", x: "x" };

export function RangeBar({ days, network }: { days: RangeDays; network: Network }) {
  return (
    <div className="an-bar-wrap">
      <div className="an-bar">
        <nav aria-label="Time range">
          <ul className="an-range">
            {RANGE_DAYS.map((d) => (
              <li key={d} style={{ display: "contents" }}>
                <Link href={hrefFor(d, network)} aria-current={d === days ? "true" : undefined} data-testid={`range-${d}`}>{d} days</Link>
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label="Network">
          <ul className="an-chips">
            {NETWORKS.map((n) => (
              <li key={n}>
                <Link className="an-chip" href={hrefFor(days, n)} aria-current={n === network ? "true" : undefined} data-testid={`net-${n}`}>
                  {MARK[n] ? (
                    <span className="ct"><svg className="i" aria-hidden="true" focusable="false"><use href={`#i-${MARK[n]}`} /></svg></span>
                  ) : null}
                  {NETWORK_LABEL[n]}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}

const ICON: Record<"posts" | "views" | "interactions" | "followers", React.ReactNode> = {
  posts: <path d="m22 2-7 20-4-9-9-4ZM22 2 11 13" />,
  views: (
    <>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  interactions: <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />,
  followers: (
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M19 8v6M22 11h-6" />
    </>
  ),
};

function Tile({ id, label, big, ng, delta, tone, note, reasons, dates }: { id: keyof typeof ICON; label: string; big: string | null; ng: string | null; delta: string; tone: string; note: string; reasons?: string[]; dates?: { asOf: string | null; kept: string[] } }) {
  return (
    <li className="an-tot" data-testid={`tile-${id}`}>
      <div className="lab">
        <span className="tile-s" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false">{ICON[id]}</svg></span>
        <h3>{label}</h3>
      </div>
      {big !== null ? <p className="val" data-testid={`tile-${id}-value`}>{big}</p> : <p className="val ng" data-testid={`tile-${id}-words`}>{ng}</p>}
      <p className={`d ${tone}`}>{delta}</p>
      <p className="note">{note}</p>
      {dates?.asOf ? <p className="asof" data-testid={`tile-${id}-asof`}>{dates.asOf}</p> : null}
      {dates?.kept.map((k) => <p key={k} className="asof kept" data-testid={`tile-${id}-kept`}>{k}</p>)}
      {reasons && reasons.length > 0 ? (
        <ul className="why" aria-label={`${label}: posts left out`}>
          {reasons.map((r) => <li key={r}>{r}</li>)}
        </ul>
      ) : null}
    </li>
  );
}

/** `from` is who may no longer show a post: the one network of the tile, or "the network" when it mixes networks (M1). */
export function Tiles({ days, posts, views, interactions, followers, from, timeZone }: { days: RangeDays; posts: PostsTile; views: ViewsTile; interactions: InteractionsTile; followers: FollowersTile; from: string; timeZone: string }) {
  const p = postsTileLines(posts, days);
  const v = viewsTileLines(views);
  const i = interactionsTileLines(interactions);
  const f = followersTileLines(followers);
  const vDates = viewsAsOfLines(views, from, timeZone);
  const iDates = asOfLines(interactions.kind === "number" ? interactions.asOf : null, from, timeZone);
  const detail = f.detail;
  return (
    <>
      <ul className="an-totals">
        <Tile id="posts" label={TILE.posts} big={posts.value.toLocaleString("en-GB")} ng={null} delta={p.delta} tone={p.tone} note={p.note} />
        <Tile id="views" label={TILE.views} big={v.big} ng={v.ng} delta="Nothing to compare fairly yet." tone="na" note={v.note} dates={vDates} />
        <Tile id="interactions" label={TILE.interactions} big={i.big} ng={i.ng} delta="Nothing to compare fairly yet." tone="na" note={i.note} reasons={i.reasons} dates={iDates} />
        <Tile id="followers" label={TILE.followers} big={f.big} ng={f.ng} delta={f.delta} tone={f.tone} note={f.note} reasons={detail} />
      </ul>
    </>
  );
}

export function HowWeCount() {
  return (
    <details className="an-how">
      <summary>How we count</summary>
      <ul>
        {PAGE.how.map(([name, text]) => (
          <li key={name}><b>{name}</b>: {text}</li>
        ))}
      </ul>
    </details>
  );
}

export function CostLine(props: Parameters<typeof costLine>[0]) {
  const c = costLine(props);
  return (
    <section className="an-cost" aria-labelledby="an-cost-h" data-testid="cost-line">
      <h2 id="an-cost-h" className="sr-only">What reading costs</h2>
      <b>{c.headline}</b>
      <p>{c.detail}</p>
    </section>
  );
}
