import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setupPipeline, type Pipeline } from "@/test-support/pipeline";
import { collectExport } from "@/lib/export";

// S-301 (report card): the website's counting rules (website/src/lib/record/*.mjs) read the app's REAL export. The website tests build exports in code
// from the scope's probes; THIS test makes them with the real worker, resolver, sweeper and exporter against a real Postgres and a fake Bluesky, so if
// export.ts, the attempt codes or the worker change, the record's idea of an export fails here and not on Daksh's first real run.
// Real Postgres; skipped when TEST_DATABASE_URL is not set (CI sets it). No post text, account name or error sentence may reach the ledger: planted below.
const url = process.env.TEST_DATABASE_URL;
const PLANTED = "PLANTED-S301-sentence-do-not-publish";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Mod = any;
const site = path.resolve(import.meta.dirname, "../../website/src/lib/record");
const load = (f: string): Promise<Mod> => import(/* @vite-ignore */ pathToFileURL(path.join(site, f)).href);

describe.skipIf(!url)("the report card reads the app's real export (Postgres + fake Bluesky + the real worker)", () => {
  let p: Pipeline;
  let doc: any;
  let merge: Mod;
  let classify: Mod;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    for (const m of ["log", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation(() => {});
    delete process.env.DISCORD_WEBHOOK_URL;
    delete process.env.NTFY_TOPIC;
    p = await setupPipeline();
    merge = await load("merge.mjs");
    classify = await load("classify.mjs");
    const { fake, pool } = p;
    const post = async (name: string, dueInMs = -1000) => {
      const r = await p.scheduled(`${PLANTED} ${name}`, dueInMs);
      ids[name] = r.variantId;
      return r.variantId;
    };
    const again = async (id: string) => {
      // "Post it now" / the retry coming due: the variant is scheduled again and the same real worker sends it
      await pool.query("update post_variants set status = 'scheduled', scheduled_at = now() - interval '1 second', retry_at = null where id = $1", [id]);
      await p.publish.publishVariant(id);
    };

    // P0: a plain send
    await p.publish.publishVariant(await post("p0"));
    // P3: Bluesky refuses (400), then I send it again
    fake.createRecordBehavior = { status: 400, body: { error: "InvalidRequest", message: `${PLANTED} refused` } };
    const p3 = await post("p3");
    await p.publish.publishVariant(p3);
    fake.createRecordBehavior = "ok";
    await again(p3);
    // P4: 429, then the automatic retry
    fake.createRecordBehavior = { status: 429, headers: { "retry-after": "1" }, body: { error: "RateLimitExceeded", message: "slow down" } };
    const p4 = await post("p4");
    await p.publish.publishVariant(p4);
    fake.createRecordBehavior = "ok";
    await again(p4);
    // P8: the connection drops, nothing is stored, the resolver proves it absent after the grace, the retry sends it
    fake.createRecordBehavior = "drop";
    const p8 = await post("p8");
    await p.publish.publishVariant(p8);
    fake.createRecordBehavior = "ok";
    await p.resolve.resolveUnknownAttempts(undefined, (await import("@/worker/jobs/resolve-unknown")).NOT_FOUND_GRACE_MS + 1000);
    await again(p8);
    // unsure right now: Bluesky stored it but answered 500; nobody has resolved it yet
    fake.createRecordBehavior = "store-then-500";
    await p.publish.publishVariant(await post("unsure"));
    fake.createRecordBehavior = "ok";
    // Missed: due 30 minutes ago and never sent
    await post("missed", -30 * 60_000);
    await p.sweep.markMissed();
    // cancelled, waiting, and a draft that must not be counted
    const c = await post("cancelled", 3_600_000);
    await pool.query("update post_variants set status = 'cancelled' where id = $1", [c]);
    await post("waiting", 3_600_000);
    await p.draft(`${PLANTED} a draft`);

    doc = JSON.parse(await collectExport({ workspaceId: p.workspaceId, userId: p.userId }, { format: "json" }));
  }, 120_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await p.cleanup();
  });

  const lineOf = (ledger: any, name: string) => ledger.lines.find((l: any) => l.ref === merge.refOf(ids[name]));

  it("the export is the shape the record reads (format word, version, exportedAt) and holds the planted words the ledger must not", () => {
    expect(() => merge.readExport(doc)).not.toThrow();
    expect(JSON.stringify(doc)).toContain(PLANTED);
  });

  it("every state the real worker made lands in the outcome the scope says, with the flags the scope says", () => {
    const { ledger } = merge.mergeExport({ ledgerVersion: 1, asOf: null, unsureEvidenceFrom: null, missedEvidenceFrom: null, lines: [] }, doc);
    expect(ledger.lines.length).toBe(8); // the draft is not a platform post
    expect(lineOf(ledger, "p0")).toMatchObject({ outcome: "sent", tries: 1, path: ["ok"], everFailed: false, resentBy: null });
    expect(lineOf(ledger, "p3")).toMatchObject({ outcome: "sent", tries: 2, path: ["refused", "ok"], everFailed: true, resentBy: "me" });
    expect(lineOf(ledger, "p4")).toMatchObject({ outcome: "sent", tries: 2, path: ["refused", "ok"], everFailed: true, resentBy: "auto_or_me" });
    expect(lineOf(ledger, "p8")).toMatchObject({ outcome: "sent", tries: 2, path: ["absent_by_lookup", "ok"], everUnsure: true, unsureEnding: "proven_absent", maybeLive: true, doubleCandidate: "lookup_absent_then_retry" });
    expect(lineOf(ledger, "unsure")).toMatchObject({ outcome: "unsure_now", everUnsure: true, unsureEnding: "still_unsure" });
    expect(lineOf(ledger, "missed")).toMatchObject({ outcome: "missed", tries: 0, everMissed: true });
    expect(lineOf(ledger, "cancelled")).toMatchObject({ outcome: "cancelled" });
    expect(lineOf(ledger, "waiting")).toMatchObject({ outcome: "waiting" });
    // none of them may carry an attempt code the record does not know (R13): a new code in the app would show here
    for (const l of ledger.lines) expect(l.path, l.ref).not.toContain("review");
  });

  it("the ledger written from the real export is valid, grows only, and holds no text, name, error sentence or id", async () => {
    const schema = await load("ledger-schema.mjs");
    const { ledger } = merge.mergeExport({ ledgerVersion: 1, asOf: null, unsureEvidenceFrom: null, missedEvidenceFrom: null, lines: [] }, doc);
    expect(schema.validateLedger(ledger)).toEqual([]);
    const text: string = schema.ledgerToText(ledger);
    for (const bad of [PLANTED, "slow down", "Invalid record", ...Object.values(ids), p.workspaceId, p.userId, "did:plc", "app.bsky", "Tester"]) expect(text, bad).not.toContain(bad);
    // the second run of the same export changes nothing
    expect(schema.ledgerToText(merge.mergeExport(ledger, doc).ledger)).toBe(text);
  });

  it("the six boxes add up to the platform posts, and the Missed post (no look) is under 'Did not go out'", async () => {
    const summary = await load("summary.mjs");
    const { ledger } = merge.mergeExport({ ledgerVersion: 1, asOf: null, unsureEvidenceFrom: null, missedEvidenceFrom: null, lines: [] }, doc);
    const s = summary.summarize(ledger);
    expect(summary.sumProblems(s)).toEqual([]);
    expect(s.n).toBe(8);
    expect(s.boxes).toEqual({ sent: 4, did_not_go_out: 1, not_seen_may_be_live: 0, not_sure_now: 1, waiting: 1, cancelled: 1 });
  });

  it("the record's classifier and the app agree on what a counted platform post is (a draft is not one)", () => {
    const variants = doc.posts.flatMap((x: any) => x.variants);
    const counted = variants.filter((v: any) => classify.classifyVariant(v, doc.exportedAt) !== null);
    // every post also has copy-only tabs for the platforms with no account (status draft): those are not platform posts
    expect(variants.filter((v: any) => v.status !== "draft").length).toBe(8);
    expect(counted.length).toBe(8);
    expect(variants.length).toBeGreaterThan(counted.length);
  });
});
