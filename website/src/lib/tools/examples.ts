// "Try an example" buttons on the counter page: texts that show the cases other free counters get wrong.
// Plain data, so a test can check that each example really shows what its label says.
export type Example = { id: string; label: string; text: string };

export const EXAMPLES: readonly Example[] = [
  {
    id: "links",
    label: "Two long links",
    text: "Shipped v0.3 today: https://example.com/blog/launch-notes?utm_source=x and docs at https://github.com/example/example/blob/main/README.md - feedback welcome!",
  },
  { id: "family", label: "A family emoji", text: "Family \u{1F468}\u200D\u{1F469}\u200D\u{1F467}" },
  { id: "smileys", label: "130 smiley faces", text: "\u{1F600}".repeat(130) },
];
