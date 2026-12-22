import Link from "next/link";
import { Icon } from "@/components/sv/icons";
import { VIEW_WORDS, CAL_VIEWS, calHref, type CalLocation, type CalView } from "@/lib/week-view-calendar";

// The Week / Month / List switch (S-188). Three plain links: no script, so they work with Tab and Enter, and the address says which one is open.
export function CalSwitch({ view, targets, now }: { view: CalView; targets: Record<CalView, CalLocation>; now: { monday: string; month: string } }) {
  return (
    <nav className="cal-switch" aria-label="How to see your posts" data-testid="cal-switch">
      {CAL_VIEWS.map((v) => (
        <Link key={v} href={calHref(targets[v], now)} aria-current={v === view ? "page" : undefined} data-testid={`cal-tab-${v}`} prefetch={false}>
          {VIEW_WORDS[v]}
        </Link>
      ))}
    </nav>
  );
}

/** The title, earlier / today / later, and the zone line of a grid. */
export function CalToolbar({
  title,
  isCurrent,
  currentWord,
  prev,
  next,
  today,
  unit,
  zone,
  children,
}: {
  title: string;
  isCurrent: boolean;
  /** "This week" / "This month" */
  currentWord: string;
  prev: string;
  next: string;
  /** The address of the current week or month. */
  today: string;
  unit: "week" | "month";
  zone: string;
  /** The switch, placed beside the title. */
  children: React.ReactNode;
}) {
  return (
    <div className="cal-bar">
      <div className="cal-title">
        <h2 className="cal-h" data-testid="week-label">{title}</h2>
        {isCurrent ? <span className="tchip" data-state="scheduled">{currentWord}</span> : null}
      </div>
      {children}
      <div className="cal-steps">
        <Link className="icon-btn" href={prev} aria-label={`Earlier ${unit}`} data-testid="cal-earlier" prefetch={false}><Icon id="left" /></Link>
        <Link className="btn btn-ghost btn-sm" href={today} aria-current={isCurrent ? "date" : undefined} data-testid="cal-today" prefetch={false}>Today</Link>
        <Link className="icon-btn" href={next} aria-label={`Later ${unit}`} data-testid="cal-later" prefetch={false}><Icon id="right" /></Link>
      </div>
      <p className="cal-zone" data-testid="cal-zone">
        Your schedule in <strong>{zone}</strong>. Weeks start on Monday. Change the time zone in <Link className="link-btn" href="/settings">Settings</Link>.
      </p>
    </div>
  );
}
