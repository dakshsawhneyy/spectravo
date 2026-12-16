import { redirect } from "next/navigation";
import { TwoFactorPanel } from "@/components/security/two-factor-panel";
import { SvShell, whoIs } from "@/components/sv/sv-shell";
import { getCurrentUser } from "@/lib/auth";
import { getPool } from "@/lib/db";
import type { PanelState } from "@/lib/security-panel";
import { pendingSetup, twoFactorState, unusedRecoveryCodes } from "@/lib/two-factor";

export const dynamic = "force-dynamic";

// The account security page (S-136 step 7): optional two-factor sign-in. Everything on it is the signed-in person's own; the actions
// behind it (src/app/security-actions.ts) check the session and ask for the password again before they change anything.
export default async function SecurityPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const who = { userId: user.userId, workspaceId: user.workspaceId, email: user.email };
  const state = await twoFactorState(user.userId, user.workspaceId);
  let initial: PanelState = { state };
  if (state === "pending") {
    const p = await pendingSetup(who);
    initial = p ? { state: "pending", secret: p.secret, uri: p.uri } : { state: "off" };
  } else if (state === "on") {
    initial = { state: "on", unused: await unusedRecoveryCodes(user.userId, user.workspaceId) };
  }
  const u = await getPool().query("select display_name from users where id = $1 and workspace_id = $2", [user.userId, user.workspaceId]);

  return (
    <SvShell active="security" user={whoIs(user.email, (u.rows[0]?.display_name as string | null) ?? null)}>
      <section className="page-hero">
        <h1 className="mid">Account <em>security.</em></h1>
      </section>
      <TwoFactorPanel initial={initial} />
      <p className="note-line" style={{ marginTop: 24 }}>
        Wrong passwords are limited (5 tries from one address, then a wait of up to 15 minutes), and a lost password has no email reset in this version.
        See docs/security.md in the project for the details and for the way out of a lockout.
      </p>
    </SvShell>
  );
}
