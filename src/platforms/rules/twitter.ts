// The ONE place the `twitter-text` package is imported (X's own counting library).
//
// Why a wrapper: the package ships two builds that disagree on shape. Its CommonJS build (Node, vitest)
// has named exports; its ES-module build (what Next/esbuild pick for the browser) has ONLY a default
// export object. A plain `import { parseTweet } from "twitter-text"` therefore works in the tests and
// fails the browser build. `import * as` + "take .default when it is there" works in both.
import * as ns from "twitter-text";

type TwitterText = typeof ns;
const mod = ns as unknown as TwitterText & { default?: TwitterText };

const lib: TwitterText = mod.default && typeof mod.default.parseTweet === "function" ? mod.default : mod;

export const parseTweet = lib.parseTweet;
export const hasInvalidCharacters = lib.hasInvalidCharacters;
export const extractHashtags = lib.extractHashtags;
export const extractUrlsWithIndices = lib.extractUrlsWithIndices;
export const extractHashtagsWithIndices = lib.extractHashtagsWithIndices;
