import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const FETCH_BANNED =
  "Do not call fetch directly in provider code. Use providerFetch from @/lib/provider-http: it adds the 12 s timeout, and without it a hung platform call can outlive the worker's shutdown and leave a publish attempt stuck in 'started' (review findings A9 / N1).";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // N1 (M1 fix review): every platform call must go through providerFetch.
  // Applies to provider code and to the worker (which only calls providers).
  // src/lib/provider-http.ts is deliberately OUTSIDE these folders: it is the one
  // file allowed to call the real fetch. Tests may use fetch to talk to their fakes.
  {
    // S-283 (design S-234 N5): the analytics logic (src/lib/analytics) never calls a platform itself; the readers it is handed do, through providerFetch.
    files: ["src/providers/**/*.{ts,tsx,mts}", "src/worker/**/*.{ts,tsx,mts}", "src/lib/oauth/**/*.{ts,tsx,mts}", "src/lib/analytics/**/*.{ts,tsx,mts}"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-globals": ["error", { name: "fetch", message: FETCH_BANNED }],
      "no-restricted-properties": [
        "error",
        ...["globalThis", "global", "window", "self"].map((object) => ({
          object,
          property: "fetch",
          message: FETCH_BANNED,
        })),
      ],
      "no-restricted-syntax": [
        "error",
        // x.fetch(...), x["fetch"](...) and `const { fetch } = something`
        { selector: "MemberExpression[property.name='fetch']", message: FETCH_BANNED },
        { selector: "MemberExpression[computed=true][property.value='fetch']", message: FETCH_BANNED },
        { selector: "ObjectPattern > Property[key.name='fetch']", message: FETCH_BANNED },
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: ["undici", "node-fetch", "axios", "got", "ky", "superagent", "http", "https", "node:http", "node:https", "http2", "node:http2"].map(
            (name) => ({ name, message: FETCH_BANNED }),
          ),
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated bundles (npm run build:worker). Not our code, so do not lint it.
    "dist/**",
    // The marketing site is its own app with its own lint config (website/eslint.config.mjs).
    "website/**",
  ]),
]);

export default eslintConfig;
