import { GitHubIcon } from "./icons";
import { Logo } from "./logo";
import { ThemeToggle } from "./theme-toggle";
import { REPO_URL } from "~/lib/site";

const NAV = [
  { href: "#how", label: "How it works" },
  { href: "#status", label: "Status demo" },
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
          <a href={REPO_URL} className="btn btn-ghost btn-sm" target="_blank" rel="noopener noreferrer">
            <GitHubIcon />
            <span className="hidden sm:inline">Star on GitHub</span>
            <span className="sm:hidden">GitHub</span>
          </a>
          <details className="relative lg:hidden">
            <summary className="grid size-9 cursor-pointer list-none place-items-center rounded-full text-muted hover:bg-subtle hover:text-fg [&::-webkit-details-marker]:hidden" aria-label="Open the section menu">
              <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
                <path d="M4 8h16M4 16h16" />
              </svg>
            </summary>
            <nav aria-label="Sections" className="absolute right-0 top-11 grid w-56 gap-0.5 rounded-2xl bg-surface p-2 shadow-[var(--sh-pop)]">
              {NAV.map((n) => (
                <a key={n.href} href={n.href} className="rounded-xl px-3 py-2.5 text-[15px] font-medium hover:bg-subtle">
                  {n.label}
                </a>
              ))}
            </nav>
          </details>
        </div>
      </div>
    </header>
  );
}
