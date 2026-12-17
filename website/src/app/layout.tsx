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
// What link previews say (Open Graph + X card). The card must not promise more than the product does today (S-038 M1):
// keep it in step with the pill on the page and the text in public/og.png.
const SOCIAL_DESCRIPTION = "Pre-launch. Open-source scheduler you run yourself. v0.1 posts to Bluesky; X and LinkedIn are in progress. Built in public.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  alternates: { canonical: SITE_URL },
  title: "Spectravo: an open-source social scheduler you run yourself",
  description:
    "Pre-launch, built in public. An open-source social scheduler you run yourself: schedule a post and get told when it's live or why it isn't. v0.1 posts to Bluesky; X and LinkedIn are in progress.",
  openGraph: {
    title: "Spectravo: an open-source social scheduler you run yourself",
    description: SOCIAL_DESCRIPTION,
    type: "website",
    url: SITE_URL,
    siteName: "Spectravo",
    images: [{ url: OG_IMAGE, width: 1200, height: 630, alt: "Spectravo: pre-launch, open-source scheduler you run yourself" }],
  },
  twitter: { card: "summary_large_image", description: SOCIAL_DESCRIPTION, images: [OG_IMAGE] },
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
