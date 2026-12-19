import { beforeEach, describe, expect, it, vi } from "vitest";
import { EXPORT_BATCH } from "@/lib/export";

// S-157 (S-156 finding 4, E1): back-pressure of the export route, measured on the real route handler. The route must not read the next
// database batch until the browser has taken the last piece. Before this test the only guard was a regex on the source text.
// No database: a fake pool counts the queries that read posts.
const state = vi.hoisted(() => ({ postQueries: 0, pages: [] as Array<Array<Record<string, unknown>>>, user: null as null | { userId: string; workspaceId: string } }));

vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => state.user }));
vi.mock("@/lib/db", () => ({
  getPool: () => ({
    query: async (text: string) => {
      if (/from posts\b/.test(text)) return { rows: state.pages[state.postQueries++] ?? [] };
      if (/now\(\)::text/.test(text)) return { rows: [{ t: "2026-12-17 00:00:00+00" }] };
      if (/from users/.test(text)) return { rows: [{ timezone: "UTC" }] };
      return { rows: [] };
    },
  }),
}));

const postRow = (n: number) => ({
  id: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`, body: `post ${n}`, created_at: new Date("2026-12-01T00:00:00Z"), updated_at: new Date("2026-12-01T00:00:00Z"), cursor_ts: "2026-12-01 00:00:00+00",
});
// Five FULL pages: a page shorter than the batch ends the export, so only full ones keep the generator asking for more.
const fullPage = (k: number) => Array.from({ length: EXPORT_BATCH }, (_, i) => postRow(k * EXPORT_BATCH + i));
const settle = () => new Promise((r) => setTimeout(r, 30));

describe("GET /api/export is back-pressured: one database batch per piece the browser takes", () => {
  beforeEach(() => {
    state.postQueries = 0;
    state.pages = [0, 1, 2, 3, 4].map(fullPage);
    state.user = { userId: "u", workspaceId: "w" };
  });

  it("answers without having read a single batch of posts, and does not read ahead while nobody reads the body", async () => {
    const { GET } = await import("@/app/api/export/route");
    const res = await GET(new Request("http://localhost/api/export?format=csv"));
    expect(res.status).toBe(200);
    expect(state.postQueries).toBe(0); // the header went out first
    await settle();
    expect(state.postQueries).toBe(0); // and nothing is read while the body sits unread (a browser that is slow, or a proxy that is full)
  });

  it("reads one more batch for each piece taken, never more, and none after the reader leaves", async () => {
    const { GET } = await import("@/app/api/export/route");
    const res = await GET(new Request("http://localhost/api/export?format=csv"));
    const reader = res.body!.getReader();
    const first = await reader.read(); // the header
    expect(new TextDecoder().decode(first.value)).toContain("post_id");
    await settle();
    expect(state.postQueries).toBeLessThanOrEqual(1);
    const second = await reader.read(); // the first batch of posts
    expect(second.done).toBe(false);
    expect(new TextDecoder().decode(second.value)).toContain("post 0");
    await settle();
    expect(state.postQueries).toBeLessThanOrEqual(2);
    expect(state.postQueries).toBeGreaterThanOrEqual(1);
    await reader.cancel(); // the browser went away
    const at = state.postQueries;
    await settle();
    expect(state.postQueries).toBe(at); // nothing was read after the cancel, and 5 pages were available
    expect(at).toBeLessThan(state.pages.length);
  });

  it("when the whole body is read, every page is read exactly once (back-pressure does not lose rows)", async () => {
    const { GET } = await import("@/app/api/export/route");
    state.pages = [fullPage(0), fullPage(1), [postRow(9000)]];
    const res = await GET(new Request("http://localhost/api/export?format=csv"));
    const text = await res.text();
    expect(state.postQueries).toBe(3);
    expect(text.split("\r\n").filter((l) => /^[0-9a-f-]{36},/.test(l))).toHaveLength(2 * EXPORT_BATCH + 1);
  });

  it("signed out: 401 and no query at all", async () => {
    state.user = null;
    const { GET } = await import("@/app/api/export/route");
    const res = await GET(new Request("http://localhost/api/export?format=csv"));
    expect(res.status).toBe(401);
    expect(state.postQueries).toBe(0);
  });
});
