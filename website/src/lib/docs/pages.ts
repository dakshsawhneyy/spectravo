// The docs pages: where they live and what they are called. One list, read by the pages' metadata, the docs front page, the footer link and the checks.
// Paths have NO base path in them (the server side adds `withBase()`).
import type { DocPageInfo } from "./types";

export const DOCS_HOME = { path: "/docs/", h1: "Spectravo docs", title: "Spectravo docs: install, run, connect | Spectravo", description: "How to install Spectravo, where to run it, and how to connect Bluesky, LinkedIn and (not yet) X. Written for people who run it themselves.", linkText: "Docs" } as const;

export const DOC_PAGES: readonly DocPageInfo[] = [
  {
    slug: "install",
    path: "/docs/install/",
    h1: "Install Spectravo",
    title: "Install Spectravo on Windows, macOS or Linux | Spectravo",
    description: "One command installs Spectravo with Docker. Steps for Windows (WSL2), macOS and Linux, what you should see, and which computers have really been tested.",
    linkText: "Install",
    summary: "One command, for Windows (WSL2), macOS and Linux, with what is tested and what is not.",
  },
  {
    slug: "where-to-run",
    path: "/docs/where-to-run/",
    h1: "Where to run Spectravo: your computer or a server",
    title: "Where to run Spectravo: laptop or server | Spectravo",
    description: "Run Spectravo on your laptop, or on a server through an SSH tunnel. Why 127.0.0.1 and localhost are two different sites and why APP_BASE_URL must match.",
    linkText: "Where to run it",
    summary: "Your laptop or a server with an SSH tunnel, and why the address you open must match APP_BASE_URL.",
  },
  {
    slug: "connect-bluesky",
    path: "/docs/connect-bluesky/",
    h1: "Connect Bluesky",
    title: "Connect Bluesky to Spectravo with an app password | Spectravo",
    description: "Connect Bluesky with an app password, not your main password. What Spectravo keeps, what the error messages mean, and what to do when the login stops working.",
    linkText: "Connect Bluesky",
    summary: "An app password, what Spectravo keeps, and what its messages mean. This one works today.",
  },
  {
    slug: "connect-linkedin",
    path: "/docs/connect-linkedin/",
    h1: "Connect LinkedIn",
    title: "Connect LinkedIn to Spectravo: Company Page, app, keys | Spectravo",
    description: "Connect LinkedIn with your own LinkedIn app: the Company Page it needs, the two products to add, the exact redirect address, and the login that ends after about 60 days.",
    linkText: "Connect LinkedIn",
    summary: "Your own LinkedIn app: the Company Page, the two products, the exact address, and the 60-day login.",
  },
  {
    slug: "connect-x",
    path: "/docs/connect-x/",
    h1: "Connect X: not available yet",
    title: "Connect X to Spectravo: not available yet | Spectravo",
    description: "Spectravo cannot post to X yet. What it will need when it can: your own X developer account and prepaid credits. Nothing on this page works today.",
    linkText: "Connect X (not yet)",
    summary: "Not available yet. What it will need: your own X developer account and prepaid credits.",
  },
  {
    slug: "troubleshooting",
    path: "/docs/troubleshooting/",
    h1: "Troubleshooting",
    title: "Spectravo troubleshooting: real errors and fixes | Spectravo",
    description: "The errors people really hit: redirect_uri does not match, APP_BASE_URL not set, being signed out on the wrong address, Windows shells, and logins that end.",
    linkText: "Troubleshooting",
    summary: "The errors people really hit, in the words you see, with what to do.",
  },
];

export const docPageInfo = (slug: DocPageInfo["slug"]): DocPageInfo => {
  const p = DOC_PAGES.find((d) => d.slug === slug);
  if (!p) throw new Error(`unknown docs page ${slug}`);
  return p;
};

/** Every site path a docs sentence may link to (with the trailing slash the export writes). */
export const SITE_PATHS: readonly string[] = ["/", "/#faq", DOCS_HOME.path, ...DOC_PAGES.map((p) => p.path)];
