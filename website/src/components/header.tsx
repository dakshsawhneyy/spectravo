import { GitHubIcon } from "./icons";
import { Logo } from "./logo";
import { MobileMenu } from "./mobile-menu";
import { ThemeToggle } from "./theme-toggle";
import { REPO_URL } from "~/lib/site";

const NAV = [
  { href: "#how", label: "How it works" },
  { href: "#status", label: "Try it" },
  { href: "#install", label: "Install" },
  { href: "#compare", label: "Compare" },
  { href: "#journey", label: "Build log" },
  { href: "#faq", label: "FAQ" },
];

export function Header() {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-bg/80 backdrop-blur-xl">
      <div className="wrap flex h-16 items-center justify-between gap-4">
        <Logo />
        <nav aria-label="Sections" className="hidden items-center gap-1 lg:flex">
          {NAV.map((n) => (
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
          <MobileMenu items={NAV} />
        </div>
      </div>
    </header>
  );
}
