import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { CheckByHand } from "@/components/check-by-hand";
import { ScheduleFields } from "@/components/schedule-fields";
import { artFor, Face } from "@/components/sv/art";
import { CopyButton } from "@/components/sv/copy-button";
import { Icon, PIcon } from "@/components/sv/icons";
import { SvShell, whoIs } from "@/components/sv/sv-shell";
import { getCurrentUser } from "@/lib/auth";
import { checkByHandWords, editWordsNote, postAgainNote } from "@/lib/check-by-hand-words";
import { bannerStillTrue as isBannerStillTrue } from "@/lib/post-banner";
import { getPool } from "@/lib/db";
import { loadPostView, scheduleSetOf, type PostTab } from "@/lib/post-view";
import { noAccountWords } from "@/lib/platform-status";
import { connectHref } from "@/lib/return-path";
import { SCHEDULE_MESSAGES, SCHEDULE_OK_CODES, bannerTabOf, messageFor, platformsFromParam, withPlatforms } from "@/lib/schedule-messages";
import { missedGraceSeconds } from "@/lib/schedule-policy";
import { shownOfTab } from "@/lib/tab-shown";
import type { Shown } from "@/lib/status";
import { reconnectLinkFor } from "@/lib/week-view";
import { PLATFORM_RULES } from "@/platforms/rules";
import { cancelAction, postItNowAction, rescheduleAction } from "../../actions";
import { letMeEditAction, markLiveAction, saveEditedTextAction, sendAgainAction } from "./check-actions";
import { copyIntoNewPostAction } from "../../compose-actions";

export const dynamic = "force-dynamic";

// The page for one post (M4 S3b-safety, N4 + F6): ONE card per tab, each with its OWN text, its own state and its own buttons.
// A post written in the composer has up to four tabs: the ones on the calendar (connected AND included) say what is happening to
// them; the others say plainly that they were NOT sent ("not connected", "coming soon", "switched off"), so a mixed post never looks like it went everywhere.
// It re-draws itself every 2 seconds while a tab is about to go out or in flight (AutoRefresh).
export default async function PostStatusPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ m?: string; pl?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/");
  const { id } = await params;
  const { m, pl } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();

  const pool = getPool();
  const view = await loadPostView(user.workspaceId, id);
  if (!view) notFound();
  const u = await pool.query("select display_name from users where id = $1 and workspace_id = $2", [user.userId, user.workspaceId]);
  const graceMinutes = Math.round(missedGraceSeconds() / 60);

  const onCalendar = scheduleSetOf(view.tabs);
  const shownOf = (t: PostTab) => shownOfTab(t, graceMinutes);
  const states = new Map(onCalendar.map((t) => [t.variantId, shownOf(t)]));
  // M5a A5: while the check-by-hand choices are still closed (the provider's waiting time), the page re-draws itself so they appear without a reload.
  const waitingForGate = onCalendar.some((t) => t.humanCheck !== null && !t.humanCheck.open);
  const anyInFlight = [...states.values()].some((s) => s.inFlight) || waitingForGate;

  // The ?m= banner travels in the URL and survives auto-refresh, so hide it once the post has moved on
  // (a green "Scheduled." above a "Missed" box would be a lie; neither is "Sending it again now." above a new try that already settled: S-174 L5).
  const bannerStillTrue = isBannerStillTrue(m, onCalendar.map((t) => ({ platform: t.platform, state: states.get(t.variantId)?.state ?? "other" })), platformsFromParam(pl)[0]);

  // Alerts that could not be delivered (yet): say so, so a silent Discord never looks like "nothing happened".
  const alerts = onCalendar.length
    ? await pool.query("select channel, status from alerts where workspace_id = $1 and post_variant_id = any($2::uuid[]) and status <> 'sent'", [user.workspaceId, onCalendar.map((t) => t.variantId)])
    : { rows: [] as Array<{ channel: string; status: string }> };

  const hasDraftTab = view.tabs.some((t) => t.status === "draft");
  const allDraft = view.tabs.every((t) => t.status === "draft");
  // The one platform-named sentence in the ?m= banner (the "it is being sent" one) names this post's platform.
  const { platform: bannerPlatform, stuckUnknown: bannerStuck } = bannerTabOf(view.tabs, platformsFromParam(pl)[0]);
  const bannerText = (code: string) => messageFor(SCHEDULE_MESSAGES, code, bannerPlatform, bannerStuck);

  return (
    <SvShell active="posts" user={whoIs(user.email, (u.rows[0]?.display_name as string | null) ?? null)}>
      <AutoRefresh active={anyInFlight} />
      <Link href="/" className="back"><Icon id="left" />Posts</Link>
      <section className="page-hero">
        <h1 className="mid">{allDraft ? <>A <em>draft.</em></> : <>Your <em>post.</em></>}</h1>
        <p className="lede">{allDraft ? "Nothing here was scheduled or sent." : "Every platform has its own card: its own text, its own state, its own buttons."}</p>
      </section>

      {m && bannerText(m) && bannerStillTrue ? (
        <p role={SCHEDULE_OK_CODES.has(m) ? "status" : "alert"} className={`alert ${SCHEDULE_OK_CODES.has(m) ? "good" : "bad"}`}>
          {SCHEDULE_OK_CODES.has(m) ? bannerText(m) : m === "already_sending" || m.startsWith("check_") ? bannerText(m) : withPlatforms(bannerText(m) ?? "", platformsFromParam(pl))}
        </p>
      ) : null}

      {alerts.rows.length > 0 ? (
        <p className="alert plain" data-testid="alert-undelivered">
          {alerts.rows.some((a) => a.status === "gave_up")
            ? "Spectravo could not deliver an alert about this post to your alert channel and has stopped trying. The states below are still correct."
            : "An alert about this post has not been delivered yet. Spectravo keeps trying; the states below are still correct."}
        </p>
      ) : null}

      <section className="card pad stack-gap" aria-labelledby="mainH">
        <div className="tc-head">
          <div>
            <h2 className="sec" id="mainH">Main text</h2>
            <p className="sec-sub">{allDraft ? "What the draft says. Each platform below follows it until you give that platform its own words." : "The text the post was written from. Each platform below shows the text it really has."}</p>
          </div>
          <span className="sp" />
          <div className="tc-acts">
            {hasDraftTab ? <Link className="btn btn-primary btn-sm" href={`/compose/${view.postId}`}>Open in the composer</Link> : null}
            <form action={copyIntoNewPostAction}>
              <input type="hidden" name="postId" value={view.postId} />
              <button type="submit" className="btn btn-ghost btn-sm"><Icon id="copy" />Copy into new post</button>
            </form>
          </div>
        </div>
        <div className="main-quote" data-testid="main-text">{view.main}</div>
      </section>

      <div className="tabs-grid" style={{ marginTop: 22 }}>
        {view.tabs.map((t) => (
          <TabCard key={t.variantId} t={t} main={view.main} revision={view.revision} postId={view.postId} shown={states.get(t.variantId) ?? null} defaultTimeZone={t.scheduledTimezone ?? "UTC"} />
        ))}
      </div>
    </SvShell>
  );
}

function TabCard({ t, main, revision, postId, shown, defaultTimeZone }: { t: PostTab; main: string; revision: number; postId: string; shown: Shown | null; defaultTimeZone: string }) {
  const name = t.platform ? PLATFORM_RULES[t.platform].label : "A tab";
  const onCalendar = t.connected && t.included;
  const noAccount = noAccountWords(t.platform);
  const state = onCalendar ? (t.status === "draft" ? "draft" : (shown?.state ?? "draft")) : "muted";
  const canCancel = onCalendar && (t.status === "scheduled" || t.status === "paused");
  const canReschedule = onCalendar && ["scheduled", "cancelled", "missed", "failed"].includes(t.status);
  const canPostNow = onCalendar && ["cancelled", "missed", "failed"].includes(t.status);
  // What the user is looking at right now. The server refuses to schedule anything else (design 1b).
  const seenFields = (
    <>
      <input type="hidden" name="variantId" value={t.variantId} />
      <input type="hidden" name="seenRevision" value={revision} />
      <input type="hidden" name="seenText" value={t.body} />
      <input type="hidden" name="seenMain" value={main} />
    </>
  );
  // F2: a tab that follows the main text but holds OLDER text asks before it moves. F4: if that text is frozen, only "Keep" is possible.
  const older = t.linked && t.body !== main && (canReschedule || canPostNow);
  const choice = older ? (
    t.frozen ? (
      <>
        <input type="hidden" name="choice" value="keep" />
        <p className="frozen-note" data-testid="frozen-keep-only">
          This tab holds OLDER text than the main text, and that text can no longer be changed: an attempt to send it may already be live. It can only go out as it is. To say the new text, copy it into a new post.
        </p>
      </>
    ) : (
      <fieldset className="choice" data-testid="old-text-choice">
        <legend>This tab would post OLD text. Which text should go out?</legend>
        <label>
          <input type="radio" name="choice" value="use_main" required />
          <span><b>Use the main text now</b><span className="q">{main}</span></span>
        </label>
        <label>
          <input type="radio" name="choice" value="keep" required />
          <span><b>Keep this tab&apos;s text</b><span className="q">{t.body}</span></span>
        </label>
      </fieldset>
    )
  ) : null;

  return (
    <article className="tabcard" data-state={state} data-platform={t.platform ?? "unknown"} data-testid={`tab-${t.platform ?? "unknown"}`}>
      <div className="tc-head">
        <span className="ptile">{t.platform ? <PIcon id={t.platform} /> : null}</span>
        <div>
          <h3>{name}</h3>
          <small>{t.connected ? (t.accountLabel ? `@${t.accountLabel.replace(/^@/, "")}` : "connected") : noAccount.chip.toLowerCase()}</small>
        </div>
        <span className="sp" />
        {onCalendar ? <Face art={artFor(state)} size={44} className="face" /> : null}
      </div>

      <ul className="chips" data-testid="tab-chips">
        {onCalendar ? (
          <li className="tchip" data-state={state}>{t.status === "draft" ? "Draft" : (shown?.label ?? t.status)}</li>
        ) : (
          <li className="tchip" data-state="muted">{t.connected ? `${name}: switched off` : `${name}: ${noAccount.chip.toLowerCase()}, not sent`}</li>
        )}
        <li className="tchip" data-state="muted">{t.linked ? "Follows main text" : "Own text"}</li>
      </ul>

      <div className="tc-body" data-testid="tab-body">{t.body}</div>

      {onCalendar && shown && t.status !== "draft" ? (
        <div className="tc-status" data-state={shown.state} aria-live="polite">
          <b>{shown.label}</b>
          <p>{shown.detail}</p>
          {shown.link ? <p><a href={shown.link} target="_blank" rel="noopener noreferrer">View it on {name}</a></p> : null}
          {shown.state === "paused" && t.platform ? (
            <p><Link className="link-btn" href={reconnectLinkFor(t.platform, name).href} data-testid="paused-reconnect">{reconnectLinkFor(t.platform, name).text}</Link></p>
          ) : null}
        </div>
      ) : null}
      {onCalendar && t.humanCheck ? (
        <CheckByHand
          variantId={t.variantId}
          attemptId={t.humanCheck.attemptId}
          words={checkByHandWords(name, { afterMinutes: t.humanCheck.afterMs / 60_000, minutesLeft: t.humanCheck.minutesLeft, platform: t.platform ?? undefined })}
          open={t.humanCheck.open}
          canEdit={t.humanCheck.canEdit}
          actions={{ live: markLiveAction, again: sendAgainAction, edit: letMeEditAction }}
        />
      ) : null}
      {onCalendar && t.status === "draft" ? <div className="tc-status"><b>Draft</b><p>Not scheduled yet. Open it in the composer to schedule it.</p></div> : null}
      {!onCalendar ? (
        <div className="tc-status">
          <b>{t.connected ? "Switched off" : noAccount.chip}</b>
          <p>
            {t.connected ? `${name} is switched off for this post, so nothing is sent there.` : noAccount.line}
            {!t.connected && noAccount.kind === "connect" ? <> <Link className="link-btn" href={connectHref(null)}>Connect {name}</Link></> : null}
          </p>
        </div>
      ) : null}

      {t.frozen && onCalendar && !t.humanCheck ? (
        <p className="frozen-note" data-testid="frozen-note">
          This text can no longer be changed here: an attempt to send it may already be live. To say it again, copy it into a new post.
        </p>
      ) : null}

      <div className="tc-acts">
        {!onCalendar ? <CopyButton text={t.body} /> : null}
        {canCancel ? (
          <form action={cancelAction}>
            <input type="hidden" name="variantId" value={t.variantId} />
            <button type="submit" className="btn btn-ghost btn-xs btn-danger-ghost">Cancel this one</button>
          </form>
        ) : null}
        {t.frozen && onCalendar ? (
          <form action={copyIntoNewPostAction}>
            <input type="hidden" name="postId" value={postId} />
            <button type="submit" className="btn btn-primary btn-xs"><Icon id="copy" />Copy into new post</button>
          </form>
        ) : null}
      </div>

      {onCalendar && t.wordsEditable ? (
        <form action={saveEditedTextAction} className="tc-form cbh-edit-words" data-testid="edit-words">
          <h4>Change the words</h4>
          <input type="hidden" name="variantId" value={t.variantId} />
          <input type="hidden" name="seenRevision" value={revision} />
          <input type="hidden" name="seenText" value={t.body} />
          <label className="sr-only" htmlFor={`words-${t.variantId}`}>The words of this post for {name}</label>
          <textarea id={`words-${t.variantId}`} name="newText" defaultValue={t.body} rows={6} required />
          <p className="cbh-note" data-testid="edit-words-note">{editWordsNote(name)}</p>
          <div className="tc-acts"><button type="submit" className="btn btn-primary btn-xs" data-testid="edit-words-save">Save the new words</button></div>
        </form>
      ) : null}

      {/* S-174 F1: a tab a person settled with "It is not there": the warning sits right above the two buttons that send it again, not only inside the "send it again" box. */}
      {(canPostNow || canReschedule) && shown?.lookedNotSeen ? <p className="frozen-note" data-testid="post-again-note">{postAgainNote(name)}</p> : null}

      {canPostNow ? (
        <form action={postItNowAction} className="tc-form">
          {seenFields}
          {choice}
          <div className="tc-acts"><button type="submit" className="btn btn-primary btn-xs">Post it now</button></div>
        </form>
      ) : null}
      {canReschedule ? (
        <form action={rescheduleAction} className="tc-form">
          <h4>{t.status === "scheduled" ? "Change the time" : "Schedule it again"}</h4>
          {seenFields}
          {choice}
          <ScheduleFields defaultTimeZone={defaultTimeZone} idPrefix={`r-${t.platform ?? "x"}`} />
          <div className="tc-acts"><button type="submit" className="btn btn-ghost btn-xs">{t.status === "scheduled" ? "Move it" : "Schedule it"}</button></div>
        </form>
      ) : null}
    </article>
  );
}
