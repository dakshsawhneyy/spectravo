import Link from "next/link";
import { logoutAction } from "@/app/actions";
import { Icon, IconSprite } from "@/components/sv/icons";
import { ExportFooterLinks } from "@/components/sv/export-links";
import { BrowserZone } from "@/components/sv/browser-zone";
import { ThemeToggle } from "@/components/sv/theme-toggle";
import { ExpiryBanner } from "@/components/wizard/expiry-banner";
import "@/app/sv/sv.css";
import "@/app/sv/sv-pages.css";
import "@/app/sv/sv-week.css";

// The page frame of the approved composer look: brand, nav, theme, account, footer. Every signed-in page uses it.
// (Server component; only the theme button is client code.)
export function SvShell({
  active,
  user,
  children,
  footnote,
}: {
  active: "write" | "posts" | "week" | "analytics" | "settings" | "security" | null;
  user: { name: string; initials: string };
  children: React.ReactNode;
  footnote?: React.ReactNode;
}) {
  return (
    <div className="sv" data-theme="light">
      <IconSprite />
      <BrowserZone />
      <a className="skip" href="#top">Skip to the page</a>
      <div className="wrap">
        <header className="top">
          <Link className="brand" href="/" aria-label="Spectravo, home">
            <svg viewBox="0 0 32 32" aria-hidden="true"><use href="#i-logo" /></svg>
            Spectravo
          </Link>
          <nav className="nav" aria-label="Main">
            <Link href="/compose" aria-current={active === "write" ? "page" : undefined}>Write</Link>
            <Link href="/" aria-current={active === "posts" ? "page" : undefined}>Posts</Link>
            <Link href="/week" aria-current={active === "week" ? "page" : undefined}>Week</Link>
            <Link href="/analytics" aria-current={active === "analytics" ? "page" : undefined}>Analytics</Link>
            <Link href="/settings" aria-current={active === "settings" ? "page" : undefined}>Settings</Link>
            <Link href="/security" aria-current={active === "security" ? "page" : undefined}>Security</Link>
          </nav>
          <span className="sp" />
          <ThemeToggle />
          <div className="acct" title={user.name}>
            <span className="avatar" aria-hidden="true">{user.initials}</span>
            <span className="nm">{user.name}</span>
          </div>
          <form action={logoutAction}>
            <button type="submit" className="btn btn-ghost btn-sm">
              <Icon id="plug" />
              Sign out
            </button>
          </form>
        </header>
        <ExpiryBanner />
        <main id="top">{children}</main>
        <footer>
          <p>
            Buddies are original characters made with Gemini by Daksh Sawhney. Fonts: Geist and Bricolage Grotesque (SIL OFL). {footnote}
          </p>
          <p>Spectravo is open source and built in public.</p>
          <ExportFooterLinks />
        </footer>
      </div>
    </div>
  );
}

/** Name + initials for the header and the previews, from what the account has (display name, else the part before the @). */
export function whoIs(email: string, displayName: string | null): { name: string; initials: string } {
  const name = (displayName && displayName.trim()) || email.split("@")[0] || "You";
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  const initials = ((parts[0]?.[0] ?? "") + (parts.length > 1 ? (parts[parts.length - 1][0] ?? "") : (parts[0]?.[1] ?? ""))).toUpperCase() || "YO";
  return { name, initials };
}
