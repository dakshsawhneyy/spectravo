// The suggestion log (M4 S5b; work/builder/m4-design.md 7b): one row per suggestion the user asked for, and what they did with it.
//
// What goes in: the text of ONE tab and what the rules (fit.ts) suggested for it. Nothing else about the person: no account, no
// time zone, no device. The rows live in the user's own database (variant_suggestions, deleted with the post), are sent nowhere, and
// nothing learns from them in M4.
//
// Rules of the log:
//   * written only when the user opens the suggestion (presses "Suggest a fit" / "Split into a thread"), never per keystroke and never
//     by autosave (autosave updates tab rows in place, so these rows survive it);
//   * the SERVER makes the suggestion again from the text with the same rules and stores THAT, so a row can only hold something the
//     rules really produced (a browser cannot write its own text into the log);
//   * the same suggestion for the same tab is ONE row (unique on tab + hash): opening the panel again adds nothing;
//   * Accept / Dismiss change that row's status; undoing an Accept puts it back to "shown" (the tab no longer has the text);
//   * at most 50 rows per tab: the oldest dismissed go first, then the oldest shown, accepted ones last.
import { createHash } from "node:crypto";
import { getPool } from "@/lib/db";
import { fit, splitThread, FIT_PRODUCER, THREAD_PRODUCER } from "@/platforms/rules/fit";
import { isPlatformId, type PlatformId } from "@/platforms/rules";

export const SUGGESTION_CAP = 50;
const FIELD_MAX_CHARS = 20_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SuggestionKind = "fit" | "thread";
export type SuggestionStatus = "shown" | "accepted" | "dismissed";

export type RecordResult =
  | { ok: true; id: string; status: SuggestionStatus; created: boolean }
  | { ok: false; code: "invalid" | "not_found" | "not_draft" | "nothing_to_suggest"; message: string };

/** The same suggestion the browser showed, made again on the server (pure: fit.ts). null = the rules have nothing to suggest for this text. */
export function suggestionFor(kind: SuggestionKind, platform: PlatformId, baseText: string): { producer: string; base: string; suggested: string; parts: string[] | null } | null {
  if (kind === "fit") {
    const r = fit(baseText, platform);
    return r.kind === "suggestion" ? { producer: FIT_PRODUCER, base: r.base, suggested: r.text, parts: null } : null;
  }
  const r = splitThread(baseText, platform);
  return r.kind === "thread" ? { producer: THREAD_PRODUCER, base: r.base, suggested: r.parts.map((p) => p.text).join("\n\n"), parts: r.parts.map((p) => p.text) } : null;
}

export const contentHash = (producer: string, base: string, suggested: string, parts: string[] | null): string =>
  createHash("sha256").update(JSON.stringify([producer, base, suggested, parts])).digest("hex");

export async function recordSuggestion(input: { workspaceId: string; postId: string; platform: string; kind: string; baseText: string }): Promise<RecordResult> {
  const { workspaceId, postId, platform, kind, baseText } = input;
  if (!UUID.test(String(postId)) || !isPlatformId(platform) || (kind !== "fit" && kind !== "thread") || typeof baseText !== "string" || baseText.length > FIELD_MAX_CHARS) {
    return { ok: false, code: "invalid", message: "That request was not valid." };
  }
  const s = suggestionFor(kind, platform, baseText);
  if (!s) return { ok: false, code: "nothing_to_suggest", message: "The rules have nothing to suggest for this text." };

  const client = await getPool().connect();
  try {
    await client.query("begin");
    const v = await client.query(
      `select v.id, v.status
         from post_variants v
         left join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
        where v.workspace_id = $1 and v.post_id = $2 and v.thread_position = 0 and coalesce(c.platform, v.pending_platform) = $3
        for no key update of v`, // S-128 F8: ONE writer per tab at a time (a share lock let two inserts both count 50 and both stay: 53 rows)
      [workspaceId, postId, platform],
    );
    if (v.rowCount === 0) {
      await client.query("rollback");
      return { ok: false, code: "not_found", message: "That platform's text was not found." };
    }
    if (v.rows[0].status !== "draft") {
      await client.query("rollback");
      return { ok: false, code: "not_draft", message: "That platform's text already left the composer." };
    }
    const variantId = v.rows[0].id as string;
    const hash = contentHash(s.producer, s.base, s.suggested, s.parts);
    const ins = await client.query(
      `insert into variant_suggestions (workspace_id, post_variant_id, source, producer, base_text, suggested_text, suggested_parts, status, content_hash)
       values ($1, $2, 'rules', $3, $4, $5, $6::jsonb, 'shown', $7)
       on conflict (post_variant_id, content_hash) do nothing
       returning id, status`,
      [workspaceId, variantId, s.producer, s.base, s.suggested, s.parts ? JSON.stringify(s.parts) : null, hash],
    );
    let row = ins.rows[0] as { id: string; status: SuggestionStatus } | undefined;
    const created = !!row;
    if (!row) {
      const old = await client.query("select id, status from variant_suggestions where post_variant_id = $1 and content_hash = $2", [variantId, hash]);
      row = old.rows[0] as { id: string; status: SuggestionStatus };
    } else {
      // cap: oldest dismissed first, then oldest shown, accepted last; never the row just written
      await client.query(
        `delete from variant_suggestions
          where id in (
            select id from variant_suggestions
             where post_variant_id = $1 and id <> $2
             order by case status when 'dismissed' then 0 when 'shown' then 1 else 2 end, created_at, id
             limit greatest(0, (select count(*) from variant_suggestions where post_variant_id = $1) - $3::int))`,
        [variantId, row.id, SUGGESTION_CAP],
      );
    }
    await client.query("commit");
    return { ok: true, id: row.id, status: row.status, created };
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export type ResolveResult = { ok: true; status: SuggestionStatus } | { ok: false; code: "invalid" | "not_found"; message: string };

/** The user's answer: accepted, dismissed, or (after Undo) shown again. Only this workspace's rows. */
export async function resolveSuggestion(input: { workspaceId: string; id: string; status: string }): Promise<ResolveResult> {
  if (!UUID.test(String(input.id)) || !["accepted", "dismissed", "shown"].includes(input.status)) return { ok: false, code: "invalid", message: "That request was not valid." };
  const r = await getPool().query(
    `update variant_suggestions
        set status = $3, resolved_at = case when $3 = 'shown' then null else now() end
      where id = $1 and workspace_id = $2
      returning status`,
    [input.id, input.workspaceId, input.status],
  );
  if (r.rowCount === 0) return { ok: false, code: "not_found", message: "That suggestion was not found." };
  return { ok: true, status: r.rows[0].status as SuggestionStatus };
}
