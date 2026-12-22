import Link from "next/link";
import { redirect } from "next/navigation";
import { TwoFactorPanel } from "@/components/security/two-factor-panel";
import { signOutEverywhereAction } from "@/app/security-actions";
import { SvShell, whoIs } from "@/components/sv/sv-shell";
import { getCurrentUser } from "@/lib/auth";
import { getPool } from "@/lib/db";
import { LOGIN_LIMITS } from "@/lib/login-limit";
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
        <p className="lede">Sign-in protection. Your time zone, alerts and connected accounts are in <Link className="link-btn" href="/settings" data-testid="security-to-settings">Settings</Link>.</p>
      </section>
      <TwoFactorPanel initial={initial} />
      <section className="card pad stack-gap" aria-labelledby="soH" data-testid="sign-out-everywhere" style={{ marginTop: 16 }}>
        <h2 className="sec" id="soH">Sign out everywhere</h2>
        <p className="sec-sub">
          Ends every sign-in of your account on every browser, this one included, and makes each browser forget that it was ever &quot;known&quot;. Everyone then has to sign in again with the
          password (and the 2FA code, if it is on). Use it if you think someone else has had access to your account, a lost laptop, or after you changed the password by hand.
        </p>
        <form action={signOutEverywhereAction}>
          <button type="submit" className="btn btn-primary">Sign out everywhere</button>
        </form>
      </section>
      <p className="note-line" style={{ marginTop: 24 }}>
        Wrong passwords are limited. A browser you have signed in with before has {LOGIN_LIMITS.known} tries of its own per {LOGIN_LIMITS.windowMinutes} minutes, which a stranger cannot use up.
        Any other browser shares its tries with everyone who types the same email: {LOGIN_LIMITS.pair} wrong tries from one address, and without a reverse proxy in front of Spectravo
        (the default) every visitor counts as one address, so {LOGIN_LIMITS.pair} wrong tries from anybody, then a wait of up to {LOGIN_LIMITS.windowMinutes} minutes. A stranger can therefore keep a
        new or cleaned-out browser from signing in for as long as he keeps guessing; a browser you used before still gets in. A lost password has no email reset in this version.
        See docs/security.md in the project for the details and for the way out of a lockout.
      </p>
    </SvShell>
  );
}
