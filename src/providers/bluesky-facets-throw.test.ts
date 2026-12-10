import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { FakeBluesky } from "@/test-support/fake-bluesky";

// S-130: if building the facets itself ever blows up (a bug, an odd string), the post must still go out, as plain text, with the same text.
// A mocked buildFacets that throws is the only way to reach that safety net: nothing else in the chain can throw.
vi.mock("@/platforms/rules/bluesky-facets", async (orig) => {
  const real = await orig<typeof import("@/platforms/rules/bluesky-facets")>();
  return { ...real, buildFacets: () => { throw new Error("facet bug"); } };
});

import { blueskyProvider } from "./bluesky";

const fake = new FakeBluesky();
beforeAll(async () => {
  await fake.start();
  process.env.BLUESKY_SERVICE_URL = fake.url;
});
afterAll(() => fake.stop());

describe("a bug while building facets never costs the post", () => {
  it("the post is sent with the same text and no facets", async () => {
    const t = fake.newTokens();
    const key = blueskyProvider.newPlatformKey();
    const text = "read https://example.com/a #tag";
    const outcome = await blueskyProvider.publish({
      credentials: { accessToken: t.accessJwt, refreshToken: t.refreshJwt, accountId: fake.did, accountLabel: fake.handle },
      text,
      platformKey: key,
      onCredentialsRefreshed: async () => undefined,
    });
    expect(outcome.outcome).toBe("succeeded");
    const rec = fake.recordObjects.get(key) as { text: string; facets?: unknown };
    expect(rec.text).toBe(text);
    expect(rec.facets).toBeUndefined();
  });
});
