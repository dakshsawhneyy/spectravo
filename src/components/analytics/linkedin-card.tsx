// The LinkedIn card and the empty state of the Analytics page (S-299 R6, design 6.4 and 1.5). The LinkedIn card says honestly that LinkedIn does not share this: its icon,
// the account label, the exact words of 6.4, and NO number, no chart, not even a 0 (R10). It is shown only when a LinkedIn connection exists.
import Image from "next/image";
import Link from "next/link";
import scene from "@/app/sv/art/scene-calendar.webp";
import { LINKEDIN_CARD, PAGE } from "@/lib/analytics/lines";

export function LinkedInCard({ label }: { label: string }) {
  return (
    <section className="an-card an-li" aria-labelledby="an-li-h" data-testid="linkedin-card" style={{ listStyle: "none" }}>
      <header className="an-head">
        <span className="an-ptile" aria-hidden="true"><svg className="i" focusable="false"><use href="#i-linkedin" /></svg></span>
        <div className="an-who">
          <h3 id="an-li-h">LinkedIn</h3>
          <p>{label}</p>
        </div>
      </header>
      <p><b>{LINKEDIN_CARD.lead}</b> {LINKEDIN_CARD.body}</p>
    </section>
  );
}

export function EmptyState() {
  return (
    <section className="an-empty" aria-labelledby="an-empty-h" data-testid="analytics-empty">
      <div className="an-scene"><Image src={scene} alt="A sleepy lavender buddy curled up on a desk calendar" unoptimized /></div>
      <div>
        <h2 id="an-empty-h">Nothing to count <em>yet.</em></h2>
        <p className="big">{PAGE.empty.body}</p>
        <div className="an-acts">
          <Link className="btn btn-primary" href="/compose">Write your first post</Link>
          <Link className="btn btn-ghost" href="/settings">Connect a network</Link>
        </div>
        <ul className="an-conn">
          {PAGE.empty.rows.map((r) => (
            <li key={r.id}>
              <span className="an-ptile" aria-hidden="true"><svg className="i" focusable="false"><use href={`#i-${r.id}`} /></svg></span>
              <div><b>{r.name}</b><span className="s">{r.status}</span></div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
