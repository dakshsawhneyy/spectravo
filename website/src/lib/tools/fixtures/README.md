# Test fixtures for the free tool pages

Copied unchanged from the Research Intern's S-030 test kit (`work/research/free-tools-check-tests/`, run 5 Dec 2026):

| File | What it is |
|---|---|
| `s030-inputs.json` | The exact test strings: T1 two links, T2 family emoji, T3 NFD "café", T4 300 letters + family emoji, T5 130 smiley faces, S1 a long thread text, P1 a multi-line text |
| `s030-reference-counts.json` | What an independent reference says for each: X = `twitter-text` 3.1.0 `parseTweet().weightedLength`; Bluesky = `@atproto/api` `RichText.graphemeLength`; Threads = emoji counted as UTF-8 bytes (Meta's docs); LinkedIn = code points |

The reference counts were made by `reference.js` in the kit, not by the app's code, so a test that compares them with the page's numbers
checks the app's rules against an outside source. Public text and numbers only: no account data, no tokens.
One known difference: for T3 (`cafe` + a separate accent mark) the reference counts the accent as a character on Threads (5); Meta's page does not
say how it counts that, and the app counts one whole character as 1 (4). The tests name that case.
