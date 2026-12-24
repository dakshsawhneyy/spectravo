import { GitHubIcon } from "./icons";
import { Logo } from "./logo";
import { MobileMenu } from "./mobile-menu";
import { ThemeToggle } from "./theme-toggle";
import { REPO_URL, withBase } from "~/lib/site";
import { DOCS_HOME } from "~/lib/docs/pages";

const NAV = [
  { href: "#how", label: "How it works" },
  { href: "#features", label: "Features" },
  { href: "#install", label: "Install" },
  { href: "#faq", label: "FAQ" },
];

/** `home` is the front page's URL (with the base path). Leave it out on the front page itself, where "#how" is enough. */
export function Header({ home = "" }: { home?: string }) {
  const nav = [...NAV.map((n) => ({ ...n, href: `${home}${n.href}` })), { href: withBase(DOCS_HOME.path), label: "Docs" }];
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-bg/80 backdrop-blur-xl">
      <div className="wrap flex h-16 items-center justify-between gap-4">
        <Logo href={home || "#top"} label={home ? "Spectravo, home" : undefined} />
        <nav aria-label="Sections" className="hidden items-center gap-1 lg:flex">
          {nav.map((n) => (
            <a key={n.href} href={n.href} className="rounded-full px-3 py-1.5 text-[14px] font-medium text-muted transition-colors hover:bg-subtle hover:text-fg">
              {n.label}
            </a>
          ))}
        </nav>
        <div className="flex items-center gap-1.5">
          <ThemeToggle />
          <a href={REPO_URL} className="btn btn-primary btn-sm" target="_blank" rel="noopener noreferrer">
            <GitHubIcon />
            <span className="hidden sm:inline">Star on GitHub</span>
            <span className="sm:hidden">GitHub</span>
          </a>
          <MobileMenu items={nav} />
        </div>
      </div>
    </header>
  );
}
