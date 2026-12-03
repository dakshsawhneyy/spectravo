import { blueskyProvider } from "./bluesky";
import type { Provider } from "./types";

// One place that maps a connection's platform to its provider. LinkedIn and X (M5)
// are added here and nowhere else.
const providers: Record<string, Provider> = {
  bluesky: blueskyProvider,
};

export function getProvider(platform: string): Provider | null {
  return providers[platform] ?? null;
}
