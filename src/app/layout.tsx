import type { Metadata } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import "./globals.css";

// One font pair: Geist Sans for text, Geist Mono for code.
// We use the `geist` npm package (the font files ship inside it) instead of
// next/font/google, so building the Docker image never has to reach Google.

export const metadata: Metadata = {
  title: "Spectravo",
  description: "Write once, post to X, LinkedIn and Bluesky. Run it yourself.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${GeistSans.variable} ${GeistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
