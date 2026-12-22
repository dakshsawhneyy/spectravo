// S-174 L5: the REAL post page (rendered from real rows) after "Send again": the green banner is there while the new try is on its way, and gone once the
// new try has settled (answer lost again, or it went out). Postgres + FakeLinkedIn. Skipped when TEST_DATABASE_URL is not set (CI sets it).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let signedIn: { userId: string; workspaceId: string; email: string } | null = null;
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => signedIn }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("notFound");
  },
  useRouter: () => ({ refresh: () => {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
// S-178 M1: the shared page frame may hold ASYNC server components (A4's expiry banner reads the database); the synchronous renderer used below cannot wait for
// them ("A component suspended while responding to synchronous input"). The frame is not what these tests read, so it is replaced the way A4's and main's page tests do.
vi.mock("@/components/sv/sv-shell", () => ({
  SvShell: ({ children }: { children: ReactNode }) => createElement("div", { "data-testid": "shell" }, children),
  whoIs: (email: string) => ({ name: email, initials: "T" }),
}));

import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { FakeLinkedIn } from "@/test-support/fake-linkedin";
import { sendAgain } from "@/lib/check-by-hand";
import { LINKEDIN_HUMAN_CHECK_AFTER_MS } from "@/providers/linkedin-config";
import PostStatusPage from "@/app/posts/[id]/page";

const url = process.env.TEST_DATABASE_URL;
const GATE = LINKEDIN_HUMAN_CHECK_AFTER_MS;
const GREEN = "Sending it again now. This is a new try that you started.";

describe.skipIf(!url)("L5: the 'Sending it again now' banner goes once the new try has settled (Postgres + FakeLinkedIn)", () => {
  let p: Pipeline;
  const li = new FakeLinkedIn();
  let liConnection = "";
  let n = 0;

  beforeAll(async () => {
    delete process.env.NTFY_TOPIC;
    delete process.env.DISCORD_WEBHOOK_URL;
    for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    p = await setupPipeline();
    await li.start();
    process.env.LINKEDIN_BASE_URL = li.url;
    const saved = await p.conns.saveOAuthConnection({
      workspaceId: p.workspaceId, userId: p.userId, platform: "linkedin",
      credentials: { accessToken: li.issueToken(), refreshToken: "", accountId: li.account.sub, accountLabel: li.account.name },
      tokenExpiresAt: new Date(Date.now() + 5_184_000_000), hardExpiresAt: new Date(Date.now() + 5_184_000_000), scopes: "openid profile w_member_social", refreshTokenOptional: true,
    });
    if (!saved.ok) throw new Error(`connection not saved: ${saved.reason}`);
    liConnection = saved.connectionId;
    signedIn = { userId: p.userId, workspaceId: p.workspaceId, email: "l5@example.test" };
  }, 60_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    delete process.env.LINKEDIN_BASE_URL;
    await li.stop();
    await p?.cleanup();
  }, 60_000);

  async function resent(label: string) {
    const text = `L5 ${label} ${++n}`;
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: false }]);
    await p.moveDraft(d.postId, { kind: "now" });
    const variantId = (await p.pool.query("select id from post_variants where workspace_id = $1 and post_id = $2 and connection_id = $3", [p.workspaceId, d.postId, liConnection])).rows[0].id as string;
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(variantId);
    const attemptId = (await p.attempts(variantId))[0].id as string;
    await p.pool.query("update publish_attempts set started_at = now() - make_interval(secs => $2::double precision), finished_at = now() - make_interval(secs => $3::double precision) where id = $1", [attemptId, (GATE + 61_000) / 1000, (GATE + 60_000) / 1000]);
    const r = await sendAgain({ workspaceId: p.workspaceId, variantId, attemptId, confirmed: true });
    if (!r.ok) throw new Error(JSON.stringify(r));
    return { variantId, postId: d.postId };
  }
  const page = async (postId: string) => renderToStaticMarkup(await PostStatusPage({ params: Promise.resolve({ id: postId }), searchParams: Promise.resolve({ m: "checked_again", pl: "linkedin" }) }));

  it("queued: the banner is there; the new try is lost AGAIN: the banner is gone and the card says LinkedIn did not confirm", async () => {
    const s = await resent("lost-again");
    expect(await page(s.postId)).toContain(GREEN); // the new try is queued
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(s.variantId);
    expect((await p.attempts(s.variantId))[1].status).toBe("unknown");
    const html = await page(s.postId);
    expect(html).not.toContain(GREEN);
    expect(html).not.toContain("Sending it again now");
    expect(html).toContain("LinkedIn did not confirm this post"); // the card that is true now
  });

  it("the new try goes out: the banner is gone, the tab says Live", async () => {
    const s = await resent("went-out");
    expect(await page(s.postId)).toContain(GREEN);
    await p.publish.publishVariant(s.variantId);
    expect((await p.variant(s.variantId)).status).toBe("published");
    const html = await page(s.postId);
    expect(html).not.toContain(GREEN);
    expect(html).toContain("Your post is live on LinkedIn.");
  });

  it("the banner is about the tab that was clicked: another tab of the post that is still scheduled does not keep it alive", async () => {
    const text = `L5 mixed ${++n}`;
    const d = await p.draft(text, [{ platform: "bluesky", linked: true, included: true }]);
    await p.moveDraft(d.postId, { kind: "now" });
    const rows = (await p.pool.query("select id, connection_id from post_variants where workspace_id = $1 and post_id = $2", [p.workspaceId, d.postId])).rows;
    const linkedin = rows.find((r) => r.connection_id === liConnection)!.id as string;
    const bluesky = rows.find((r) => r.connection_id === p.connectionId)!.id as string;
    // the Bluesky tab is simply waiting for its time tomorrow; the LinkedIn tab was resent and its new try is lost again
    await p.pool.query("update post_variants set status = 'scheduled', scheduled_at = now() + interval '1 day' where id = $1", [bluesky]);
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(linkedin);
    const a1 = (await p.attempts(linkedin))[0];
    await p.pool.query("update publish_attempts set started_at = now() - interval '10 minutes', finished_at = now() - interval '9 minutes' where id = $1", [a1.id]);
    expect(await sendAgain({ workspaceId: p.workspaceId, variantId: linkedin, attemptId: a1.id as string, confirmed: true })).toMatchObject({ ok: true });
    li.postQueue.push("store-then-500");
    await p.publish.publishVariant(linkedin);
    expect((await p.attempts(linkedin))[1].status).toBe("unknown");
    const html = await page(d.postId);
    expect(html).toContain(">Scheduled<"); // the Bluesky tab is there and still waiting
    expect(html).not.toContain(GREEN);
  });
});
