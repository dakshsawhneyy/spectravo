"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { discardDraftAction, moveDraftAction, recordCopyAction, saveDraftAction, switchSameAction } from "@/app/compose-actions";
import { Buddy } from "@/components/sv/art";
import { Autosave, type AutosaveSnapshot, type SavePayload, type WireDraft } from "@/lib/autosave";
import {
  blockers, countersOf, departed, editTab, emptyModel, hasAnyText, isDraftTab, modelFromDraft,
  ownTextTabs, perPlatformOn, platformName, postable, relink, setAllIncluded, setMain, setMode, toPayload, toggleIncluded, toggleStep, trimForPlatform, type ComposerModel,
} from "@/lib/composer-model";
import { screenView } from "@/lib/composer-v3";
import { fitAreaState } from "@/lib/fit-model";
import { copyReport } from "@/lib/clipboard";
import { keyAction, KEY_HINT } from "@/lib/composer-keys";
import {
  explainNothingToSend, TOGGLE_WORDS, needsReconnect, oneTextQuestion, reconnectBlocked, type Blocked,
} from "@/lib/platform-status";
import { connectHref, draftPath } from "@/lib/return-path";
import { checkScheduleWindow, isValidTimeZone, resolveLocalTime, wallInZone } from "@/lib/schedule-time";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";
import { countGraphemes } from "@/platforms/rules";
import "@/app/sv/composer-v3.css";
import { Banners, bannerKeys } from "./banners";
import { BlockedBody, DiscardBody, ReviewBody } from "./dialogs";
import { Dock } from "./dock";
import { FitArea } from "./fit-panel";
import { blockerText, browserZone, fmtN, HM, noSub, reduced } from "./format";
import { HowTo } from "./howto";
import { Modal, useDebounced } from "./modal";
import type { When } from "./picker";
import { Toasts, useToasts } from "./toasts";
import type { ComposerInit, Review } from "./types";
import { useFit } from "./use-fit";
import { useRevealAfterTrim } from "./use-trim-reveal";
import { AllView, EachView, ToggleSwitch, TrimHelper } from "./v3-views";

// The composer screen (composer v3, S-114: the approved mockup work/design/composer-v3-toggle/index.html). The rules are NOT in here:
//   typing rules ........ src/lib/composer-model.ts      what the screen says ... src/lib/composer-v3.ts
//   words of the switch . src/lib/platform-status.ts     autosave ........ src/lib/autosave.ts
//   counters/previews ... src/platforms/rules/*          scheduling ...... moveToScheduled (server action)
// What this file does: keep the screen's state, wire the buttons, and draw the frame (the pieces are in v3-views.tsx).
//   - ONE switch. OFF = one text goes to every platform at once and every platform is a tile. ON = a list of platforms; nothing is
//     picked until the user picks one, and the picked platform gets its own box. The switch follows the data (no stored flag).
//   - "Trim it" turns the switch ON, picks that platform, gives it its own shortened text, and scrolls its box fully into view.

export type { ComposerInit } from "./types";

export function Composer({ init }: { init: ComposerInit }) {
  const router = useRouter();
  const connectedMap = useMemo(
    () => Object.fromEntries(PLATFORM_IDS.map((p) => [p, init.connections[p] !== null])) as Record<PlatformId, boolean>,
    [init.connections],
  );
  const [model, setModelState] = useState<ComposerModel>(() => (init.draft ? modelFromDraft(init.draft, connectedMap) : emptyModel(connectedMap)));
  const modelRef = useRef(model);
  useLayoutEffect(() => {
    modelRef.current = model;
  });

  // ---- autosave ----------------------------------------------------------------------------------------------------
  const [snap, setSnap] = useState<AutosaveSnapshot>({ status: init.draft ? "saved" : "idle", message: null, saved: init.draft, server: null, savedAt: null });
  const makeAutosave = useCallback(
    (clientRequestId: string, baseRevision: number | null, initial?: { draft: WireDraft; payload: SavePayload }) =>
      // N4: the id is made up when this composer opens (never kept in sessionStorage, which a duplicated browser tab copies).
      new Autosave({ clientRequestId, baseRevision, initial, send: (r) => saveDraftAction(r), onChange: (s) => setSnap(s) }),
    [],
  );
  const [autosave, setAutosave] = useState(() =>
    // a draft opened by id is already saved: pressing Schedule without typing must schedule THAT draft ("Write something first" was a bug)
    makeAutosave(init.draft?.clientRequestId ?? crypto.randomUUID(), init.draft?.revision ?? null, init.draft ? { draft: init.draft, payload: toPayload(model) } : undefined),
  );

  const update = useCallback(
    (next: ComposerModel) => {
      setModelState(next);
      autosave.edit(toPayload(next));
    },
    [autosave],
  );

  // The first confirmed save gives the draft a web address: reload comes back to it, and "Back" does not make a second draft.
  const postId = snap.saved?.postId ?? init.draft?.postId ?? null;
  const urlSet = useRef(!!init.draft);
  useEffect(() => {
    if (postId && !urlSet.current) {
      urlSet.current = true;
      window.history.replaceState(window.history.state, "", `/compose/${postId}`);
    }
  }, [postId]);

  // P4: what the SERVER says about each tab wins over what this screen believes. If a tab has left `draft` (scheduled in
  // another browser tab, say), it becomes read-only here and the banner says so, instead of the user typing into a post that left.
  const savedRev = snap.saved?.revision;
  useEffect(() => {
    const s = snap.saved;
    if (!s) return;
    const cur = modelRef.current;
    let changed = false;
    const next: ComposerModel = { ...cur, tabs: { ...cur.tabs } };
    for (const t of s.tabs) {
      const mine = cur.tabs[t.platform];
      if (t.status !== "draft" && (isDraftTab(mine) || mine.status !== t.status || mine.id !== t.id || !!mine.unsure !== !!t.unsure)) {
        next.tabs[t.platform] = { ...mine, id: t.id, status: t.status, body: t.body, linked: t.linked, included: t.included, connected: t.connected, unsure: t.unsure };
        changed = true;
      } else if (!mine.id) {
        next.tabs[t.platform] = { ...mine, id: t.id };
        changed = true;
      }
    }
    if (changed) {
      setModelState(next);
      autosave.edit(toPayload(next));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a NEW confirmed revision matters
  }, [savedRev, autosave]);

  // ---- screen state ------------------------------------------------------------------------------------------------
  /** The platform picked in the list (switch ON). null = none: after a reload, and after the switch goes OFF, nothing is picked. */
  const [picked, setPicked] = useState<PlatformId | null>(null);
  const { toasts, toast, closeToast, hold: holdToast, release: releaseToast } = useToasts();
  const [review, setReview] = useState<Review | null>(null);
  const [confirm, setConfirm] = useState<"discard" | "same" | null>(null); // "same" = the question when the switch goes OFF and platforms have their own text
  const [dockNote, setDockNote] = useState("");
  const [shaking, setShaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pkOpen, setPkOpen] = useState(false);
  const [pickReq, setPickReq] = useState(0);
  const [trimReq, setTrimReq] = useState(0);
  const [tileReq, setTileReq] = useState<{ p: PlatformId; n: number } | null>(null);
  const [when, setWhen] = useState<When | null>(null);
  const [howTo, setHowTo] = useState(init.showHowTo);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mainRef = useRef<HTMLTextAreaElement>(null);
  const tabRef = useRef<HTMLTextAreaElement>(null);
  const leaving = useRef(false);
  const going = useRef(false);

  const browserTz = useSyncExternalStore(noSub, browserZone, () => "");
  const zone = browserTz && isValidTimeZone(browserTz) ? browserTz : init.defaultTimeZone;

  // The default time: tomorrow 14:00 (or today 14:00 while that is still ahead). Set after mount: it depends on the clock.
  useEffect(() => {
    if (!zone) return;
    const now = wallInZone(new Date(), zone); // "YYYY-MM-DDTHH:mm"
    const day = now.slice(0, 10);
    let date = day;
    if (now.slice(11) >= "13:55") {
      const d = new Date(`${day}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1);
      date = d.toISOString().slice(0, 10);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- needs the browser's clock and zone
    setWhen((w) => w ?? { date, time: "14:00" });
  }, [zone]);

  // ---- derived -----------------------------------------------------------------------------------------------------
  // Counters follow the typing 150 ms late (design N1): the box itself never waits.
  const slow = useDebounced(model, 150);
  const counters = useMemo(() => countersOf(slow), [slow]);
  const pl = postable(model);
  const gone = departed(model);
  const on = perPlatformOn(model); // the switch follows the data: any platform with its own text means ON
  const tab = picked ? model.tabs[picked] : null;
  const hasText = hasAnyText(model);
  const unsaved = ["dirty", "saving", "offline", "blocked"].includes(snap.status);
  const nothingLeft = pl.length === 0 && gone.length > 0;
  const view = useMemo(
    () => screenView({ model, counters, conns: init.connections, picked, on }),
    [model, counters, init.connections, picked, on],
  );

  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (leaving.current) return;
      e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  // ---- toasts / dock note ------------------------------------------------------------------------------------------
  const refuse = useCallback((msg: string) => {
    setDockNote(msg);
    if (!reduced()) setShaking(true);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setDockNote(""), 8000);
  }, []);

  // Back from the connect screen: say so once, and take "?c=connected" out of the address so a reload does not say it again.
  const announced = useRef(false);
  useEffect(() => {
    if (!init.justConnected || announced.current) return;
    announced.current = true;
    toast("Bluesky is connected. Your draft is just as you left it.");
    window.history.replaceState(window.history.state, "", window.location.pathname);
  }, [init.justConnected, toast]);

  // ---- connect first, then come back ----------------------------------------------------------------------------
  // Save the draft, THEN leave: if it cannot be saved, stay (nothing is lost by staying). The connect screen is told where to return to.
  const goConnect = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const f = await autosave.flush();
      if (!f.ok) {
        refuse(`Your text is not saved yet, so Spectravo did not leave this screen. ${f.message}`);
        return;
      }
      leaving.current = true;
      router.push(connectHref(draftPath(f.draft?.postId ?? null)));
    } finally {
      setBusy(false);
    }
  }, [autosave, busy, refuse, router]);
  const connectLink = {
    connectHref: connectHref(draftPath(postId)),
    onConnect: (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // new tab / window: let the link work as a link
      e.preventDefault();
      void goConnect();
    },
  };

  // ---- picking a platform, and "Trim it" ------------------------------------------------------------------------
  // Picking: the platform's own box takes the cursor, and the page does not jump (the box is right under the list).
  const pick = (id: PlatformId) => {
    setPicked(id);
    setPickReq((n) => n + 1);
  };
  useEffect(() => {
    if (pickReq === 0) return;
    tabRef.current?.focus({ preventScroll: true });
  }, [pickReq]);

  // The send switches. In the ON list the switch is the same control before and after, so it keeps the cursor by itself. In an OFF tile the
  // "Send to <platform>" button is REPLACED by the tile's normal line when it is pressed (S-116 F2): the browser would drop the cursor on the
  // page body, so the cursor goes to the platform's tile (tabIndex -1, named by its heading) and the next Tab continues from there.
  const send = (p: PlatformId) => update(toggleIncluded(model, p));
  const sendFromTile = (p: PlatformId) => {
    send(p);
    setTileReq((r) => ({ p, n: (r?.n ?? 0) + 1 }));
  };
  useEffect(() => {
    if (!tileReq) return;
    document.getElementById(`tile-${tileReq.p}`)?.focus({ preventScroll: true });
  }, [tileReq]);

  // S-108 F1: after "Trim it" the platform's own box is fully on screen and clear of the bottom bar (use-trim-reveal.ts).
  useRevealAfterTrim(trimReq, tabRef);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).isConnected) return;
      if (pkOpen && !(e.target as HTMLElement).closest(".when")) setPkOpen(false);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [pkOpen]);

  // ---- typing ------------------------------------------------------------------------------------------------------
  const onMainInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => update(setMain(model, e.target.value));
  const onOwnInput = (text: string) => {
    if (!picked) return;
    update(editTab(model, picked, text).model);
  };

  // ---- the switch --------------------------------------------------------------------------------------------------
  // ON is free (every platform keeps using the main text; nothing is picked). OFF asks first when a platform has its own text (the
  // question, then the server replaces it); with nothing to replace it just goes OFF.
  const onToggle = (wantOn: boolean) => {
    if (busy || wantOn === on) return;
    const step = toggleStep(model, wantOn);
    if (step.kind === "confirm") {
      setConfirm("same");
      return;
    }
    update(step.model);
    if (!wantOn) setPicked(null);
  };
  // "Trim it": the switch goes ON, that platform is picked and gets its own text, cut at its limit (shown in its box; undo = "Use the main text again").
  const trim = (p: PlatformId) => {
    const r = trimForPlatform(model, p);
    update(r.model);
    setPicked(r.platform);
    setTrimReq((n) => n + 1);
    toast(`Shortened for ${platformName(p)}. Your main text is unchanged.`);
  };
  // ---- "Suggest a fit" and the thread preview (S5b) ------------------------------------------------------------------
  // Only in a platform's own box (switch ON), and from the over-limit helper / tile, which switch ON and pick that platform first.
  // A suggestion is made when a button is pressed, shown as a diff, and changes ONE platform's text only on Accept (use-fit.ts).
  const ensurePostId = useCallback(async () => {
    const f = await autosave.flush();
    return f.ok && f.draft ? f.draft.postId : null;
  }, [autosave]);
  const fitUi = useFit({ modelRef, picked, update, toast, closeToast, ensurePostId, tabRef });
  const suggestFromTile = (p: PlatformId) => {
    update(setMode(model, "fit"));
    setPicked(p);
    fitUi.openFit(p, "fit");
  };

  const confirmSame = async () => {
    setConfirm(null);
    setBusy(true);
    const before = modelRef.current;
    try {
      // "Use one text" also switches every platform back on. The server only replaces the text of platforms that are switched on, so switch
      // them on FIRST and save that; the server then replaces the texts it has saved (and it refuses if the draft changed meanwhile).
      update(setAllIncluded(before));
      const f = await autosave.flush();
      if (!f.ok || !f.draft) {
        update(before);
        refuse(f.ok ? "Write something first." : `Not changed: ${f.message}`);
        return;
      }
      const r = await switchSameAction({ postId: f.draft.postId, seenRevision: f.draft.revision, confirmReplace: true });
      if (!r.ok) {
        update(before);
        refuse(r.message);
        return;
      }
      const next = modelFromDraft(r.draft, connectedMap);
      next.mode = "same";
      setModelState(next);
      autosave.adopt(r.draft, toPayload(next));
      setPicked(null);
      toast("Done. Every platform now uses the main text.");
    } finally {
      setBusy(false);
    }
  };
  // "Copied" is said only after the browser says the text was written. If it refused (or there is no clipboard on this page, e.g. a
  // self-hosted install opened over plain http), the text is selected where it is on screen and the message says nothing was copied.
  const copyText = (p: PlatformId) => {
    const select = () => {
      const own = picked === p ? tabRef.current : null; // the platform's own box, when it is the one on screen
      const box = own ?? (modelRef.current.tabs[p].body === modelRef.current.main ? mainRef.current : null); // else the main box, when it holds the same text
      if (!box) return false;
      box.focus({ preventScroll: true });
      box.select();
      return true;
    };
    // "Copied" is said, and the copy written down in the log, only when the browser really wrote it (S-130 D). The log is best effort and silent: it never changes what the person sees.
    const copied = model.tabs[p].body; // what went to the clipboard is what is logged, even if more was typed since
    void copyReport(copied, `Copied, not posted. Paste it into ${platformName(p)} yourself.`, select).then(async ({ ok, message }) => {
      toast(message);
      if (!ok) return;
      try {
        const id = await ensurePostId();
        if (id) await recordCopyAction({ postId: id, platform: p, text: copied });
      } catch {
        /* bookkeeping only */
      }
    });
  };

  // ---- Schedule / Post now ---------------------------------------------------------------------------------------
  const go = async (kind: "now" | "later") => {
    if (busy || review || going.current) return;
    going.current = true; // a second press in the same instant (before the screen has re-drawn as busy) must not start a second one
    setBusy(true);
    setDockNote("");
    try {
      // Ctrl+Enter and both buttons do the same: save what is on screen, wait for the answer, and schedule THAT revision.
      const f = await autosave.flush();
      if (!f.ok) {
        refuse(f.reason === "offline" ? "Not saved: Spectravo cannot reach the server, so nothing was scheduled. Your text is still here." : f.message);
        return;
      }
      if (!f.draft) {
        refuse("Write something first.");
        return;
      }
      const saved = f.draft;
      const sm = modelFromDraft(saved, connectedMap);
      const spl = postable(sm);
      if (spl.length === 0) {
        if (saved.tabs.some((t) => t.status !== "draft")) {
          refuse("Everything that can go out is already scheduled or sent.");
          return;
        }
        // S-093: no dead end. Say what is wrong in plain words and offer the one fix.
        const why = explainNothingToSend(sm);
        if (why) setBlocked(why);
        else refuse("Nothing is switched on to send. Use the switch next to a platform.");
        return;
      }
      const stale = needsReconnect(sm, init.connections);
      if (stale.length > 0) {
        setBlocked(reconnectBlocked(stale));
        return;
      }
      const sc = countersOf(sm);
      const bad = blockers(sm, sc);
      if (bad.length > 0) {
        if (on) setPicked(bad[0]);
        refuse(
          `${bad.map((p) => blockerText(p, sc[p])).join(" ")} Nothing is scheduled until ${bad.length > 1 ? "they fit" : "it fits"}.` +
            (on ? "" : ` Shorten the main text, or press “Trim it” on the ${platformName(bad[0])} tile.`),
        );
        return;
      }
      if (kind === "later") {
        if (!when) {
          refuse("Pick a date and time first.");
          return;
        }
        const r = resolveLocalTime(`${when.date}T${when.time}`, zone);
        if (!r.ok) {
          refuse(r.message);
          return;
        }
        const w = checkScheduleWindow(r.utc);
        if (!w.ok) {
          refuse(w.message);
          return;
        }
      }
      setReview({ kind, saved, when });
    } finally {
      going.current = false;
      setBusy(false);
    }
  };

  const confirmGo = async () => {
    if (!review) return;
    const { kind, saved, when: w } = review;
    setBusy(true);
    try {
      const texts = Object.fromEntries(saved.tabs.map((t) => [t.id, t.body]));
      const r = await moveDraftAction({
        postId: saved.postId,
        revision: saved.revision,
        texts,
        at: kind === "now" || !w ? { kind: "now" } : { kind: "local", localDateTime: `${w.date}T${w.time}`, timeZone: zone },
      });
      setReview(null);
      if (r.ok) {
        leaving.current = true;
        router.push(r.note === "now" ? `/posts/${r.postId}` : `/posts/${r.postId}?m=${r.note}`);
        return;
      }
      if (r.code === "already_scheduled") {
        leaving.current = true;
        router.push(`/posts/${saved.postId}?m=already_scheduled`);
        return;
      }
      const first = "platforms" in r ? r.platforms?.[0] : undefined;
      if (first && on) setPicked(first);
      refuse(r.message + ("offerFitEach" in r && r.offerFitEach && !on ? ` Shorten the main text, or switch to “${TOGGLE_WORDS.on.label}” to shorten that platform only.` : ""));
    } finally {
      setBusy(false);
    }
  };

  // ---- discard -----------------------------------------------------------------------------------------------------
  const doDiscard = async () => {
    setConfirm(null);
    setBusy(true);
    leaving.current = true;
    autosave.cancel(); // N3: nothing retries and no late answer revives it
    const r = await discardDraftAction(postId ? { postId } : { clientRequestId: autosave.clientRequestId });
    router.push(r.ok ? "/compose" : `/?p=${r.code}`);
  };

  // ---- conflict ----------------------------------------------------------------------------------------------------
  const loadTheirs = () => {
    const s = snap.server;
    if (!s) return;
    const next = modelFromDraft(s, connectedMap);
    setModelState(next);
    autosave.adopt(s, toPayload(next));
  };
  const keepMine = () => autosave.keepMine();
  const startNew = () => {
    const a = makeAutosave(crypto.randomUUID(), null);
    urlSet.current = false;
    setSnap({ status: "idle", message: null, saved: null, server: null, savedAt: null });
    setAutosave(a);
    a.edit(toPayload(model));
    window.history.replaceState(window.history.state, "", "/compose");
  };

  // ---- keys --------------------------------------------------------------------------------------------------------
  // What each key does, and when it does nothing, is decided by keyAction (src/lib/composer-keys.ts: a plain function with its own tests).
  // This effect only asks it and acts on the answer. A key it answers `null` for is left alone, so the browser keeps its own shortcuts.
  const rowOrder = useMemo(() => view.rows.map((r) => r.p), [view.rows]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && pkOpen) setPkOpen(false);
      const a = keyAction(e, { dialogOpen: !!document.querySelector("dialog[open]"), nothingLeft, busy, perPlatformOn: on, platforms: rowOrder });
      if (!a) return;
      e.preventDefault();
      if (a.kind === "schedule") void go("later");
      else if (a.kind === "pick") pick(a.platform);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const mainChars = countGraphemes(model.main);
  const mainLocked = pl.length === 0 && gone.length > 0 && !PLATFORM_IDS.some((p) => isDraftTab(model.tabs[p]));

  // ---- the saved badge -----------------------------------------------------------------------------------------
  const badge = (() => {
    switch (snap.status) {
      case "dirty":
      case "saving":
        return { dot: "var(--warn)", text: "Saving…" };
      case "saved":
        return { dot: "", text: snap.savedAt ? `Saved ${HM(snap.savedAt)}` : "Saved" };
      case "offline":
        return { dot: "var(--fail)", text: "Not saved, retrying" };
      case "conflict":
      case "gone":
      case "blocked":
        return { dot: "var(--fail)", text: "Not saved" };
      default:
        return { dot: "var(--line-strong)", text: "Nothing to save yet" };
    }
  })();

  // ---- banners ---------------------------------------------------------------------------------------------------
  const conn = (p: PlatformId) => init.connections[p];
  const inactive = PLATFORM_IDS.filter((p) => conn(p) && !conn(p)!.active);
  const hasBanners = bannerKeys(snap, model, inactive).length > 0;

  // ---- the bottom bar ----------------------------------------------------------------------------------------------
  // the buttons and the panel inside the picked platform's own box (nothing for a platform that already left)
  const fitSlot =
    picked && view.editor ? (
      <FitArea
        {...fitAreaState(picked, { body: tab?.body ?? "", connected: !!tab?.connected }, view.editor.readOnly)}
        open={fitUi.open}
        panelRef={fitUi.panelRef}
        onSuggest={() => fitUi.openFit(picked, "fit")}
        onSplit={() => fitUi.openFit(picked, "thread")}
        onAccept={fitUi.accept}
        onDismiss={fitUi.dismiss}
        onAgain={fitUi.again}
        onEditPart={fitUi.editPart}
        onCopyPart={fitUi.copyPart(picked)}
        onCopyAll={fitUi.copyAll(picked)}
      />
    ) : null;
  const q = oneTextQuestion(ownTextTabs(model).map(platformName));

  return (
    <div className="c3" id="composer">
      <section className="c3-hero" aria-labelledby="h1">
        <h1 id="h1">Write once. Say it everywhere.</h1>
        {/* S-116 N1: the line is drawn twice in one grid cell, the other state's words invisible and hidden from readers: the box is always as
            tall as the longer of the two, so flipping the switch never makes the page below it jump (the two lines wrap differently) */}
        <p id="heroSub" className="c3-lede"><span>{view.words.lede}</span><span className="c3-ghost" aria-hidden="true">{TOGGLE_WORDS[on ? "off" : "on"].lede}</span></p>
      </section>

      {howTo ? (
        <HowTo
          onHide={() => {
            setHowTo(false);
            mainRef.current?.focus();
          }}
        />
      ) : null}

      <Banners snap={snap} model={model} postId={postId} busy={busy} inactive={inactive} onLoadTheirs={loadTheirs} onKeepMine={keepMine} onStartNew={startNew} onReconnect={() => void goConnect()} />

      <div className={`c3-grid${howTo || hasBanners ? " pushed" : ""}`}>
        {/* ============ LEFT: write ============ */}
        <section className="c3-card" aria-labelledby="wh" data-testid="write-card">
          <Buddy art="post" className="c3-b c3-b-post" width={104} />
          <div className="c3-head">
            <h2 id="wh">What do you want to say?</h2>
          </div>
          <div className="c3-main">
            <textarea
              ref={mainRef}
              id="main"
              spellCheck
              aria-label="What do you want to say?"
              placeholder="What did you build today?"
              value={model.main}
              readOnly={busy || mainLocked}
              onChange={onMainInput}
            />
            <div className="c3-cnt"><span id="mainCount">{fmtN(mainChars)} {mainChars === 1 ? "character" : "characters"}</span><span id="cntHint">{view.words.hint}</span></div>
          </div>

          <ToggleSwitch view={view} busy={busy} onChange={onToggle} />

          <div className="c3-discard">
            {/* the saved badge sits down here, never up in the corner where the post buddy peeks over the card */}
            <span className="c3-saved" id="saved" role="status" data-status={snap.status}>
              <i style={badge.dot ? { background: badge.dot, boxShadow: "none" } : undefined} />
              <span>{badge.text}</span>
            </span>
            <span className="c3-fine">Drafts save as you type. Nothing is sent until you press a button.</span>
            {/* always drawn, only hidden: when the first character arrives the row must not grow (0 px movement) */}
            {(() => {
              const can = (postId || hasText) && !PLATFORM_IDS.some((p) => !isDraftTab(model.tabs[p]));
              return (
                <button type="button" className="link-btn btn-danger-ghost" onClick={() => setConfirm("discard")} disabled={busy} style={can ? undefined : { visibility: "hidden" }} tabIndex={can ? 0 : -1} aria-hidden={!can}>Discard draft</button>
              );
            })()}
          </div>
          {/* S6: the keys, in plain words. Always the same text (the switch does not change it), so nothing moves when the switch is flipped. */}
          <p className="c3-keys" id="keyHint" data-testid="key-hint"><b>{KEY_HINT.label}:</b> {KEY_HINT.schedule} {KEY_HINT.pick} {KEY_HINT.fallback}</p>
        </section>

        {/* ============ RIGHT: where it goes ============ */}
        <section className="c3-card" aria-labelledby="rh" data-testid="where-card">
          <h2 id="rh">{view.words.heading}</h2>
          <TrimHelper view={view} onTrim={trim} onSuggest={suggestFromTile} />
          {on ? (
            <EachView
              view={view}
              conn={connectLink}
              who={init.who}
              editorValue={tab?.body ?? ""}
              taRef={tabRef}
              onPick={pick}
              onSend={send}
              onEdit={onOwnInput}
              onUseMain={(p) => update(relink(model, p))}
              onCopy={copyText}
              fit={fitSlot}
            />
          ) : (
            <AllView view={view} conn={connectLink} onTrim={trim} onSend={sendFromTile} onCopy={copyText} onSuggest={suggestFromTile} />
          )}
        </section>
      </div>

      {/* ============ the bottom bar ============ */}
      <Dock
        goes={view.goes}
        dockNote={dockNote}
        shaking={shaking}
        onShakeEnd={() => setShaking(false)}
        when={when}
        zone={zone}
        pkOpen={pkOpen}
        onTogglePicker={() => setPkOpen((o) => !o)}
        onWhen={setWhen}
        onPickerDone={() => {
          setPkOpen(false);
          document.getElementById("whenBtn")?.focus();
        }}
        nothingLeft={nothingLeft}
        postId={postId}
        busy={busy}
        onGo={(k) => void go(k)}
      />

      {/* ============ dialogs and toasts (no buddy art in them: a pose is never shown twice on this screen) ============ */}
      <Modal open={!!review} onClose={() => (busy ? undefined : setReview(null))} labelledBy="rvTitle">
        {review ? <ReviewBody review={review} zone={zone} connections={init.connections} busy={busy} onBack={() => setReview(null)} onGo={() => void confirmGo()} /> : null}
      </Modal>
      <Modal open={blocked !== null} onClose={() => setBlocked(null)} labelledBy="blTitle">
        {blocked ? (
          <BlockedBody
            blocked={blocked}
            busy={busy}
            onStay={() => setBlocked(null)}
            onFix={() => {
              const b = blocked;
              setBlocked(null);
              if (b.kind === "switch_on") update(toggleIncluded(modelRef.current, b.platform));
              else void goConnect();
            }}
          />
        ) : null}
      </Modal>
      <Modal open={confirm === "same"} onClose={() => setConfirm(null)} labelledBy="cfTitle">
        <div className="dlg-head" data-testid="one-text-dialog">
          <div>
            <h3 id="cfTitle">{q.title}</h3>
            <p>{q.body}</p>
          </div>
        </div>
        <div className="dlg-body" />
        <div className="dlg-foot">
          {/* the safe answer holds the cursor: Enter keeps the texts */}
          <button type="button" className="btn btn-primary" autoFocus data-autofocus data-testid="keep-separate" onClick={() => setConfirm(null)}>{q.keep}</button>
          <button type="button" className="btn btn-ghost" data-testid="use-one-text" onClick={() => void confirmSame()}>{q.use}</button>
        </div>
      </Modal>
      <Modal open={confirm === "discard"} onClose={() => setConfirm(null)} labelledBy="dcTitle">
        <DiscardBody onKeep={() => setConfirm(null)} onDiscard={() => void doDiscard()} />
      </Modal>
      <Toasts toasts={toasts} onHold={holdToast} onRelease={releaseToast} />
    </div>
  );
}
