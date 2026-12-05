import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { Bricolage_Grotesque } from "next/font/google";
import "./globals.css";
import { SITE_URL } from "~/lib/site";

// Headings only (Daksh, 5 Dec): more character than Geist, which every Next starter uses. Self-hosted at build
// time by next/font: no request to Google from visitors' browsers.
const display = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-display", display: "swap", axes: ["opsz"] });

// Social-card image (1200x630) lives in public/og.png; the URL is built from the one site config value.
const OG_IMAGE = new URL("og.png", SITE_URL).toString();

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  alternates: { canonical: SITE_URL },
  title: "Spectravo: write once, post everywhere",
  description:
    "An open-source social scheduler you run yourself. Write once, schedule it, and get told when it's live or why it isn't. Free, light, honest. Pre-launch, built in public.",
  openGraph: {
    title: "Spectravo: write once, post everywhere",
    description: "Open-source social scheduler you run yourself. Free, light, honest. Built in public.",
    type: "website",
    url: SITE_URL,
    siteName: "Spectravo",
    images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: "Spectravo: write once, post everywhere" }],
  },
  twitter: { card: "summary_large_image", images: [OG_IMAGE] },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f7f5" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0d0c" },
  ],
};

// Runs before first paint so the page never flashes the wrong theme.
const THEME_SCRIPT = `try{var t=localStorage.getItem('theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');document.documentElement.dataset.theme=t;document.documentElement.dataset.motion=matchMedia('(prefers-reduced-motion: reduce)').matches?'reduce':'ok'}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning className={`${GeistSans.variable} ${GeistMono.variable} ${display.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-surface focus:px-4 focus:py-2">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
