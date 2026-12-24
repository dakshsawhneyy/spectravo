import { Art } from "./art";
import { Shot } from "./shot";

// Lines quoted from install.sh's real output (branch `installer`).
const INSTALL_OUT = [
  ["$", "curl -fsSL https://raw.githubusercontent.com/dakshsawhneyy/spectravo/main/install.sh | sh"],
  ["==>", "1/5 Checking Docker"],
  ["==>", "3/5 Setting up .env and the encryption key"],
  ["", "Generated a new ENCRYPTION_KEY and saved it in .env (not shown here)."],
  ["==>", "4/5 Starting Spectravo (the first build takes a few minutes)"],
  ["==>", "5/5 Waiting for Spectravo to answer"],
  ["✓", "Spectravo is running.  Open http://localhost:3000"],
];

function Step({ n, title, body, art, artLabel, children, flip = false }: { n: string; title: string; body: string; art: string; artLabel: string; children: React.ReactNode; flip?: boolean }) {
  return (
    <li className={`grid grid-cols-1 items-center gap-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-14 ${flip ? "lg:[&>*:first-child]:order-2" : ""}`}>
      <div>
        <span className="grid size-10 place-items-center rounded-full bg-accent font-mono text-[14px] font-semibold text-white">{n}</span>
        <h3 className="mt-5 text-[clamp(1.6rem,2.6vw,2.1rem)] font-[640] leading-[1.1] tracking-[-0.02em]">{title}</h3>
        <p className="mt-3 max-w-[28rem] text-[16px] leading-relaxed text-muted">{body}</p>
      </div>
      <div className="relative">
        {children}
        {/* Flipped step (the Bluesky form): its screenshot has text right down to the bottom corners, so this buddy
            hangs BELOW the window and only touches its bottom edge (it used to cover the Alerts text). It stays
            at the right in one column and moves to the left once the text sits beside the shot (lg). */}
        <Art name={art} label={artLabel} flip={flip} className={`-mt-8 ml-auto size-[120px] sm:absolute sm:mt-0 ${flip ? "sm:-bottom-[128px] sm:right-0 sm:size-[150px] lg:right-auto lg:-left-6" : "sm:-bottom-10 sm:right-0 sm:size-[190px] xl:-right-10"}`} />
      </div>
    </li>
  );
}

export function Steps() {
  return (
    <section id="how" className="scroll-mt-20 py-24 sm:py-32">
      <div className="wrap">
        <h2 className="h2 max-w-[18ch]">Three steps from install to your first post going out.</h2>
        <ol className="mt-16 grid gap-28 sm:gap-32">
          <Step n="1" title="Install it" body="One line in your terminal. It checks Docker, makes your encryption key, starts everything and tells you when it's ready." art="install" artLabel="at a laptop, typing">
            <div className="overflow-hidden rounded-[18px] bg-[var(--code-bg)] p-5 font-mono sm:pr-36 text-[12.5px] leading-[1.9] text-[var(--code-fg)] shadow-[0_24px_50px_-28px_#000000a0] sm:p-6 sm:text-[13px]">
              {INSTALL_OUT.map(([p, t], i) => (
                <p key={i} className={i === 0 ? "mb-2 break-all" : "overflow-hidden text-ellipsis whitespace-nowrap"}>
                  <span className={p === "✓" ? "text-[#5fd39a]" : p === "$" ? "select-none text-[#5fd39a]" : "text-white/55"}>{p} </span>
                  <span className={i === 0 ? "" : p === "✓" ? "text-white" : "text-white/70"}>{t}</span>
                </p>
              ))}
            </div>
          </Step>
          <Step flip n="2" title="Connect Bluesky" body="Your handle and a Bluesky app password. Your login is encrypted and stays in your own database." art="connect" artLabel="joining two plugs">
            <Shot name="home-empty" alt="Spectravo's home page with the Connect Bluesky form" />
          </Step>
          <Step n="3" title="Write it and pick a time" body="Pick a time in your own time zone; you see it in UTC too. It goes out on time, even on the nights the clocks change." art="calendar" artLabel="carrying a calendar">
            <Shot name="schedule" alt="The schedule form with the time shown in your time zone and in UTC" />
          </Step>
        </ol>
      </div>
    </section>
  );
}
