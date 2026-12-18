import type { NextConfig } from "next";

// Security headers (design 17.3, test 63). The FIXED ones live here; the two that depend on the request (a Content-Security-Policy with
// a fresh nonce, HSTS over https) are set by src/proxy.ts (S-136 step 4) and replace the frame-ancestors-only policy below on every
// page the proxy touches. The one below stays for the files the proxy skips (the build's own static assets).
//   X-Content-Type-Options: nosniff        the browser must not guess a file type (no script from a mislabelled file)
//   Referrer-Policy: no-referrer           the OAuth callback URL carries `code` and `state`: never send it on as a Referer
//   X-Frame-Options: DENY + frame-ancestors 'none'   nobody can frame the app (clickjacking on "Post now")
//   Cache-Control: no-store on /connect/* and the OAuth callback   a code or a token page is never cached
// The two frame headers say the same thing twice on purpose: old browsers read X-Frame-Options, current ones read frame-ancestors.
const everyPage = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
  // Nothing in Spectravo needs the camera, microphone, location, payments or USB: switch them off for the page and any frame in it.
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
];
const noStore = [{ key: "Cache-Control", value: "no-store" }];

const nextConfig: NextConfig = {
  // "standalone" makes `next build` copy only the files the server really needs
  // into .next/standalone. That is what keeps the Docker image small.
  output: "standalone",

  // We do not use next/image (no photos in v1), so turn the optimizer off and
  // keep `sharp` (native image libraries, ~45 MB) out of the traced files.
  images: { unoptimized: true },
  outputFileTracingExcludes: {
    "*": ["node_modules/sharp/**", "node_modules/@img/**"],
  },

  // Tailwind v4 needs this loader rule for Turbopack (the default bundler).
  // It came from the create-next-app template; leave it as is.
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },

  // `next dev` prints every request address. The OAuth callback's address carries the one-time `code` and the `state`, and the design says
  // the route handler logs nothing about the request (S-135 F5): keep the callback out of the dev request log. (A production server,
  // `next start` and the Docker image, never logged request addresses; this option does not touch production builds.)
  // Proof: `node scripts/check-callback-logging.mjs --dev` (0 sentinels) and, as the control that the check can see a leak, `--canary`.
  logging: { incomingRequests: { ignore: [/\/api\/oauth\//] } },

  async headers() {
    return [
      { source: "/:path*", headers: everyPage },
      // The connect pages and the OAuth callback do not exist yet (M5 slice A1/A4); the rule is here first, so they are born safe.
      { source: "/connect/:path*", headers: noStore },
      { source: "/api/oauth/:platform/callback", headers: noStore },
    ];
  },
};

export default nextConfig;
