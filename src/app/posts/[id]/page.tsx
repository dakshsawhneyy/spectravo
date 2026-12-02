import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { getCurrentUser } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { describeVariant } from "@/lib/status";

export const dynamic = "force-dynamic";

// The status page for one post: queued -> publishing -> live (with link) / failed / not sure yet.
// It re-draws itself every 2 seconds while the post is still in flight (AutoRefresh).
export default async function PostStatusPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const r = await getPool().query(
    `select p.body, v.status, v.external_url, c.account_label,
            a.status as attempt_status, a.error_message, a.attempt_number
       from posts p
       join post_variants v on v.workspace_id = p.workspace_id and v.post_id = p.id
       join connections c on c.workspace_id = v.workspace_id and c.id = v.connection_id
       left join lateral (
         select status, error_message, attempt_number from publish_attempts
          where post_variant_id = v.id order by attempt_number desc limit 1
       ) a on true
      where p.workspace_id = $1 and p.id = $2`,
    [user.workspaceId, id],
  );
  const row = r.rows[0];
  if (!row) notFound();

  const shown = describeVariant({
    status: row.status,
    externalUrl: row.external_url,
    attempt: row.attempt_status ? { status: row.attempt_status, errorMessage: row.error_message } : null,
  });

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col gap-6 px-6 py-16">
      <AutoRefresh active={shown.inFlight} />
      <Link href="/" className="text-sm text-muted-foreground underline-offset-4 hover:underline">
        &larr; Back
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">Post to Bluesky (@{row.account_label})</h1>
      <blockquote className="whitespace-pre-wrap rounded-lg border px-4 py-3 text-sm">{row.body}</blockquote>

      <section data-state={shown.state} aria-live="polite" className="flex flex-col gap-2 rounded-lg bg-muted px-4 py-3">
        <p className="text-lg font-medium">{shown.label}</p>
        <p className="text-sm">{shown.detail}</p>
        {shown.link ? (
          <p>
            <a href={shown.link} target="_blank" rel="noopener noreferrer" className="font-medium underline underline-offset-4">
              View it on Bluesky
            </a>
          </p>
        ) : null}
      </section>
    </main>
  );
}
