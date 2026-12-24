// Does this platform have NO automatic way to find out whether a post went out? The PURE answer, for the website (S-210).
//
// The app's answer is isHumanOnly() in human-only.ts: it asks the provider registry (@/providers), which the website cannot import
// (it must build with only its own npm install). So the website gets this small table instead. It lists the platforms that DO have an
// automatic lookup today (only Bluesky: lookupPolicy "free"); every other platform, and any id nobody knows, is human-only, which is also
// the app's cautious default (capabilities.ts).
//
// The table cannot drift quietly: src/lib/split-equivalence.test.ts compares it with the real isHumanOnly() for every platform id and for
// ids nobody knows. When a provider changes its lookupPolicy, that test fails until this list says the same.
export const PLATFORMS_WITH_AUTOMATIC_LOOKUP: readonly string[] = ["bluesky"];

export function isHumanOnlyByTable(platform: string): boolean {
  return !PLATFORMS_WITH_AUTOMATIC_LOOKUP.includes(platform);
}
