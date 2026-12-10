"use client";

import Link from "next/link";
import { copyIntoNewPostAction } from "@/app/compose-actions";
import { Icon } from "@/components/sv/icons";
import type { AutosaveSnapshot } from "@/lib/autosave";
import { departed, isDraftTab, nameList, type ComposerModel } from "@/lib/composer-model";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";
import { HM } from "./format";

// The notices above the two cards: saving trouble, a tab that already left, a login that stopped working.
// (Moved out of composer.tsx, S-124 step 0: same words, same order, same conditions.)

type Key = "conflict" | "gone" | "blocked" | "offline" | "departed" | "reconnect";

/** Which notices are showing, in the order they are drawn. The screen asks this to know whether the cards below must make room. */
export function bannerKeys(snap: AutosaveSnapshot, model: ComposerModel, inactive: PlatformId[]): Key[] {
  const keys: Key[] = [];
  if (snap.status === "conflict") keys.push("conflict");
  if (snap.status === "gone") keys.push("gone");
  if (snap.status === "blocked" && snap.message) keys.push("blocked");
  if (snap.status === "offline") keys.push("offline");
  if (departed(model).length > 0) keys.push("departed");
  if (inactive.length > 0) keys.push("reconnect");
  return keys;
}

export type BannerProps = {
  snap: AutosaveSnapshot;
  model: ComposerModel;
  postId: string | null;
  busy: boolean;
  /** platforms that have an account whose login stopped working */
  inactive: PlatformId[];
  onLoadTheirs: () => void;
  onKeepMine: () => void;
  onStartNew: () => void;
  onReconnect: () => void;
};

export function Banners({ snap, model, postId, busy, inactive, onLoadTheirs, onKeepMine, onStartNew, onReconnect }: BannerProps) {
  const gone = departed(model);
  const one = (k: Key): React.ReactNode => {
    switch (k) {
      case "conflict":
        return (
          <div key={k} className="notice warn" role="alert">
            <div>
              <b>Changed in another tab{snap.server ? ` at ${HM(new Date(snap.server.updatedAt).getTime())}` : ""}.</b> Spectravo did not save your version, so nothing was overwritten.
              <div className="acts">
                <button type="button" className="btn btn-primary btn-xs" onClick={onLoadTheirs}>Load that version</button>
                <button type="button" className="btn btn-ghost btn-xs" onClick={onKeepMine}>Keep mine</button>
              </div>
            </div>
          </div>
        );
      case "gone":
        return (
          <div key={k} className="notice fail" role="alert">
            <div>
              <b>This draft was discarded somewhere else.</b> Your text is still on this screen.
              <div className="acts"><button type="button" className="btn btn-primary btn-xs" onClick={onStartNew}>Keep it as a new draft</button></div>
            </div>
          </div>
        );
      case "blocked":
        return (
          <div key={k} className="notice fail" role="alert">
            <div><b>Not saved.</b> {snap.message}</div>
          </div>
        );
      case "offline":
        // v2.1 said this in the buddy's bubble; the bubble is gone in v3, so it is a plain line here (nothing is lost when the connection drops)
        return (
          <div key={k} className="notice warn" role="status" data-testid="offline-banner">
            <div><b>Not saved yet.</b> Spectravo cannot reach the server. Your text is safe on this screen and it keeps trying.</div>
          </div>
        );
      case "departed": {
        const sent = gone.some((p) => ["published", "publishing"].includes(model.tabs[p].status));
        return (
          <div key={k} className="notice info" role="status" data-testid="departed-banner">
            <div>
              <b>{nameList(gone)} {gone.length > 1 ? "are" : "is"} already {sent ? "out or being sent" : "scheduled"}.</b> What you type here does not change {gone.length > 1 ? "them" : "it"}: {gone.length > 1 ? "they go" : "it goes"} out as it was when you {sent ? "sent" : "scheduled"} {gone.length > 1 ? "them" : "it"}.
              {PLATFORM_IDS.some((p) => isDraftTab(model.tabs[p])) ? " The other platforms are still drafts." : ""}
              <div className="acts">
                {postId ? <Link className="btn btn-primary btn-xs" href={`/posts/${postId}`}>See the post</Link> : null}
                {postId ? (
                  <form action={copyIntoNewPostAction}>
                    <input type="hidden" name="postId" value={postId} />
                    <button type="submit" className="btn btn-ghost btn-xs"><Icon id="copy" />Copy into new post</button>
                  </form>
                ) : null}
              </div>
            </div>
          </div>
        );
      }
      case "reconnect":
        return (
          <div key={k} className="notice warn" role="status">
            <div>
              <b>Reconnect {nameList(inactive)} first.</b> The saved login stopped working, so nothing can be scheduled to {inactive.length > 1 ? "them" : "it"} until it is connected again.
              <div className="acts"><button type="button" className="btn btn-ghost btn-xs" onClick={onReconnect} disabled={busy}>Reconnect {nameList(inactive)}</button></div>
            </div>
          </div>
        );
    }
  };
  return <div className="c3-banners" id="banners">{bannerKeys(snap, model, inactive).map(one)}</div>;
}
