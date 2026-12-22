import { blueskyProvider } from "./bluesky";
import { linkedinProvider } from "./linkedin";
import type { Provider } from "./types";

// One place that maps a connection's platform to its provider. LinkedIn (M5a) is here; X (M5b) is added here and nowhere else.
const providers: Record<string, Provider> = {
  bluesky: blueskyProvider,
  linkedin: linkedinProvider,
};

export function getProvider(platform: string): Provider | null {
  return providers[platform] ?? null;
}
