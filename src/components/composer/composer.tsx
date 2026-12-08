"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { copyIntoNewPostAction, discardDraftAction, moveDraftAction, saveDraftAction, switchSameAction } from "@/app/compose-actions";
import { Buddy } from "@/components/sv/art";
import { Icon } from "@/components/sv/icons";
import { Autosave, type AutosaveSnapshot, type SavePayload, type WireDraft } from "@/lib/autosave";
import {
  blockers, copyOnly, countersOf, departed, editTab, emptyModel, hasAnyText, isDraftTab, leftOut, modelFromDraft, nameList, overBy,
  ownTextTabs, perPlatformOn, platformName, postable, relink, setAllIncluded, setMain, toPayload, toggleIncluded, toggleStep, trimForPlatform, type ComposerModel,
} from "@/lib/composer-model";
import { screenView } from "@/lib/composer-v3";
import {
  explainNothingToSend, HOWTO_COOKIE, HOWTO_STEPS, TOGGLE_WORDS, needsReconnect, oneTextQuestion, reconnectBlocked, type Blocked,
} from "@/lib/platform-status";
import { connectHref, draftPath } from "@/lib/return-path";
import { revealDelta } from "@/lib/reveal-box";
import { checkScheduleWindow, isValidTimeZone, resolveLocalTime, wallInZone } from "@/lib/schedule-time";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";
import type { CounterState } from "@/platforms/rules/counter";
import { countGraphemes } from "@/platforms/rules";
import "@/app/sv/composer-v3.css";
import { Modal, useDebounced } from "./modal";
import { Picker, type When } from "./picker";
import { AllView, EachView, ToggleSwitch, TrimHelper } from "./v3-views";

// The composer screen (composer v3, S-114: the approved mockup work/design/composer-v3-toggle/index.html). The rules are NOT in here:
//   typing rules ........ src/lib/composer-model.ts      what the screen says ... src/lib/composer-v3.ts
//   words of the switch . src/lib/platform-status.ts     autosave ........ src/lib/autosave.ts
//   counters/previews ... src/platforms/rules/*          scheduling ...... moveToScheduled (server action)
// What this file does: keep the screen's state, wire the buttons, and draw the frame (the pieces are in v3-views.tsx).
//   - ONE switch. OFF = one text goes to every platform at once and every platform is a tile. ON = a list of platforms; nothing is
//     picked until the user picks one, and the picked platform gets its own box. The switch follows the data (no stored flag).
//   - "Trim it" turns the switch ON, picks that platform, gives it its own shortened text, and scrolls its box fully into view.

export type ComposerInit = {
  who: { name: string; initials: string };
  /** The account's saved time zone (used until the browser's own zone is known). */
  defaultTimeZone: string;
  /** Per platform: the account label and whether its login works, or null when nothing is connected. */
  connections: Record<PlatformId, { label: string; active: boolean } | null>;
  draft: WireDraft | null;
  /** The "how this works" strip: shown until the user dismisses it (a cookie, read on the server so the page is drawn right the first time). */
  showHowTo: boolean;
  /** The user came back from the connect screen (?c=connected). */
  justConnected: boolean;
};

const fmtN = (n: number) => n.toLocaleString("en-US");
const noSub = () => () => {};
const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const pad = (n: number) => String(n).padStart(2, "0");
const HM = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

type Toast = { id: number; msg: string; action?: { label: string; run: () => void }; out: boolean };
type Review = { kind: "now" | "later"; saved: WireDraft; when: When | null };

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
      if (t.status !== "draft" && (isDraftTab(mine) || mine.status !== t.status || mine.id !== t.id)) {
        next.tabs[t.platform] = { ...mine, id: t.id, status: t.status, body: t.body, linked: t.linked, included: t.included, connected: t.connected };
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
  const [toasts, setToasts] = useState<Toast[]>([]);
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
  const toastId = useRef(0);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mainRef = useRef<HTMLTextAreaElement>(null);
  const tabRef = useRef<HTMLTextAreaElement>(null);
  const leaving = useRef(false);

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
  const toast = useCallback((msg: string, action?: Toast["action"]) => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-1), { id, msg, action, out: false }]);
    setTimeout(() => setToasts((t) => t.map((x) => (x.id === id ? { ...x, out: true } : x))), action ? 9000 : 3200);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), action ? 9320 : 3520);
  }, []);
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

  // S-108 F1 (still true in v3): after "Trim it" the platform's own box is FULLY on screen and clear of the bottom bar. The cursor goes in
  // WITHOUT the browser's own scroll (the view was just redrawn), then, once the new layout is in place, we scroll so the whole box shows.
  // While the right card swaps from tiles to the list (phone: it sits under the writing card), the browser would scroll to keep the clicked
  // spot still and we would swing back: scroll anchoring is off until our own scroll is done.
  useEffect(() => {
    if (trimReq === 0) return;
    const ta = tabRef.current;
    if (!ta) return;
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.scrollTop = ta.scrollHeight; // the cursor is at the end of the text: show the end, so it is not hidden inside the box
    const rm = reduced();
    const root = document.documentElement;
    root.style.overflowAnchor = "none";
    const restore = () => {
      root.style.overflowAnchor = "";
    };
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const raf = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (cancelled || !ta.isConnected) return;
        const dock = document.getElementById("dockWrap");
        const floats = !!dock && /^(sticky|fixed)$/.test(getComputedStyle(dock).position);
        const r = ta.getBoundingClientRect();
        const dy = revealDelta({ top: r.top, bottom: r.bottom }, window.innerHeight, floats && dock ? dock.getBoundingClientRect().top : null);
        if (dy !== 0) window.scrollBy({ top: dy, behavior: rm ? "auto" : "smooth" });
        timer = setTimeout(restore, rm ? 0 : 900);
      }),
    );
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (timer) clearTimeout(timer);
      restore();
    };
  }, [trimReq]);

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
  const copyText = (p: PlatformId) => {
    void navigator.clipboard?.writeText(model.tabs[p].body).catch(() => {});
    toast(`Copied, not posted. Paste it into ${platformName(p)} yourself.`);
  };

  // ---- Schedule / Post now ---------------------------------------------------------------------------------------
  const go = async (kind: "now" | "later") => {
    if (busy || review) return;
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
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const open = !!document.querySelector("dialog[open]");
      if (e.key === "Escape" && pkOpen) setPkOpen(false);
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.isComposing && !open && !nothingLeft) {
        e.preventDefault();
        void go("later");
      }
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
  const banners: React.ReactNode[] = [];
  if (snap.status === "conflict") {
    banners.push(
      <div key="conflict" className="notice warn" role="alert">
        <div>
          <b>Changed in another tab{snap.server ? ` at ${HM(new Date(snap.server.updatedAt).getTime())}` : ""}.</b> Spectravo did not save your version, so nothing was overwritten.
          <div className="acts">
            <button type="button" className="btn btn-primary btn-xs" onClick={loadTheirs}>Load that version</button>
            <button type="button" className="btn btn-ghost btn-xs" onClick={keepMine}>Keep mine</button>
          </div>
        </div>
      </div>,
    );
  }
  if (snap.status === "gone") {
    banners.push(
      <div key="gone" className="notice fail" role="alert">
        <div>
          <b>This draft was discarded somewhere else.</b> Your text is still on this screen.
          <div className="acts"><button type="button" className="btn btn-primary btn-xs" onClick={startNew}>Keep it as a new draft</button></div>
        </div>
      </div>,
    );
  }
  if (snap.status === "blocked" && snap.message) {
    banners.push(
      <div key="blocked" className="notice fail" role="alert">
        <div><b>Not saved.</b> {snap.message}</div>
      </div>,
    );
  }
  if (snap.status === "offline") {
    // v2.1 said this in the buddy's bubble; the bubble is gone in v3, so it is a plain line here (nothing is lost when the connection drops)
    banners.push(
      <div key="offline" className="notice warn" role="status" data-testid="offline-banner">
        <div><b>Not saved yet.</b> Spectravo cannot reach the server. Your text is safe on this screen and it keeps trying.</div>
      </div>,
    );
  }
  if (gone.length > 0) {
    const sent = gone.some((p) => ["published", "publishing"].includes(model.tabs[p].status));
    banners.push(
      <div key="departed" className="notice info" role="status" data-testid="departed-banner">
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
      </div>,
    );
  }
  if (inactive.length > 0) {
    banners.push(
      <div key="reconnect" className="notice warn" role="status">
        <div>
          <b>Reconnect {nameList(inactive)} first.</b> The saved login stopped working, so nothing can be scheduled to {inactive.length > 1 ? "them" : "it"} until it is connected again.
          <div className="acts"><button type="button" className="btn btn-ghost btn-xs" onClick={() => void goConnect()} disabled={busy}>Reconnect {nameList(inactive)}</button></div>
        </div>
      </div>,
    );
  }

  // ---- the bottom bar ----------------------------------------------------------------------------------------------
  const whenNice = (() => {
    if (!when) return "Pick a time";
    const d = new Date(`${when.date}T12:00:00`);
    const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}, ${when.time}`;
  })();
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
        <section className="howto" aria-labelledby="howtoH" data-testid="howto">
          <div className="howto-head">
            <h2 id="howtoH">How this works</h2>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              data-testid="howto-dismiss"
              onClick={() => {
                document.cookie = `${HOWTO_COOKIE}=1; path=/; max-age=31536000; samesite=lax`;
                setHowTo(false);
                mainRef.current?.focus();
              }}
            >
              Got it, hide this
            </button>
          </div>
          <ol className="howto-steps">
            {HOWTO_STEPS.map((s, i) => (
              <li key={s.title}>
                <span className="n" aria-hidden="true">{i + 1}</span>
                <span><b>{s.title}.</b> {s.text}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <div className="c3-banners" id="banners">{banners}</div>

      <div className={`c3-grid${howTo || banners.length > 0 ? " pushed" : ""}`}>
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
            <div className="c3-cnt"><span id="mainCount">{fmtN(mainChars)} characters</span><span id="cntHint">{view.words.hint}</span></div>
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
        </section>

        {/* ============ RIGHT: where it goes ============ */}
        <section className="c3-card" aria-labelledby="rh" data-testid="where-card">
          <h2 id="rh">{view.words.heading}</h2>
          <TrimHelper view={view} onTrim={trim} />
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
            />
          ) : (
            <AllView view={view} conn={connectLink} onTrim={trim} onSend={sendFromTile} onCopy={copyText} />
          )}
        </section>
      </div>

      {/* ============ the bottom bar ============ */}
      <div className={`c3-dock${shaking ? " shake" : ""}`} id="dockWrap" role="group" aria-label="Schedule" onAnimationEnd={() => setShaking(false)}>
        <div className="c3-go">
          <b id="goT">{view.goes.title}</b>
          <span id="goS">{view.goes.sub}</span>
          <span className="c3-note" id="dockNote" role="status">{dockNote}</span>
        </div>
        <div className="c3-acts" id="dockActs">
          <div className="when">
            <button type="button" className="when-btn" id="whenBtn" aria-haspopup="dialog" aria-expanded={pkOpen} aria-controls="picker" onClick={() => setPkOpen((o) => !o)} disabled={nothingLeft}>
              <span className="ic"><Icon id="cal" /></span>
              <span><small>When</small><b id="whenText">{when ? `${whenNice} ${zoneShort(zone)}` : "Pick a time"}</b></span>
            </button>
            {pkOpen && when ? <Picker value={when} zone={zone} onChange={setWhen} onDone={() => { setPkOpen(false); document.getElementById("whenBtn")?.focus(); }} /> : null}
          </div>
          {nothingLeft ? (
            <>
              {postId ? <Link className="btn btn-ghost" href={`/posts/${postId}`}>See the post</Link> : null}
              {postId ? (
                <form action={copyIntoNewPostAction}>
                  <input type="hidden" name="postId" value={postId} />
                  <button type="submit" className="btn btn-primary">Copy into new post</button>
                </form>
              ) : null}
            </>
          ) : (
            <>
              <button type="button" className="btn btn-ghost" onClick={() => void go("later")} disabled={busy}>Schedule</button>
              <button type="button" className="btn btn-primary" onClick={() => void go("now")} disabled={busy}>Post now</button>
            </>
          )}
        </div>
      </div>

      {/* ============ dialogs and toasts (no buddy art in them: a pose is never shown twice on this screen) ============ */}
      <Modal open={!!review} onClose={() => (busy ? undefined : setReview(null))} labelledBy="rvTitle">
        {review ? <ReviewBody review={review} zone={zone} connections={init.connections} busy={busy} onBack={() => setReview(null)} onGo={() => void confirmGo()} /> : null}
      </Modal>
      <Modal open={blocked !== null} onClose={() => setBlocked(null)} labelledBy="blTitle">
        {blocked ? (
          <>
            <div className="dlg-head" data-testid="blocked-dialog" data-kind={blocked.kind}>
              <div>
                <h3 id="blTitle">{blocked.title}</h3>
                <p>{blocked.body}</p>
              </div>
            </div>
            <div className="dlg-body" />
            <div className="dlg-foot">
              <button type="button" className="btn btn-ghost" onClick={() => setBlocked(null)}>Stay here</button>
              <button
                type="button"
                className="btn btn-primary"
                autoFocus
                data-autofocus
                disabled={busy}
                data-testid="blocked-fix"
                onClick={() => {
                  const b = blocked;
                  setBlocked(null);
                  if (b.kind === "switch_on") update(toggleIncluded(modelRef.current, b.platform));
                  else void goConnect();
                }}
              >
                {blocked.action}
              </button>
            </div>
          </>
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
        <div className="dlg-head">
          <div><h3 id="dcTitle">Discard this draft?</h3><p>It was never scheduled or sent, so it is deleted for good. There is no trash.</p></div>
        </div>
        <div className="dlg-body" />
        <div className="dlg-foot">
          <button type="button" className="btn btn-ghost" onClick={() => setConfirm(null)}>Keep it</button>
          <button type="button" className="btn btn-primary" onClick={() => void doDiscard()}>Discard it</button>
        </div>
      </Modal>
      <div className="toasts" id="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast${t.out ? " out" : ""}`}>
            <span>{t.msg}</span>
            {t.action ? <button type="button" className="toast-act" onClick={t.action.run}>{t.action.label}</button> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

/** "X is over by 15." or, when it is not about length, the platform's own reason ("Threads allows 5 different links ..."). */
function blockerText(p: PlatformId, c: CounterState): string {
  const n = overBy(c);
  if (n > 0) return `${platformName(p)} is over by ${fmtN(n)}.`;
  return c.problems.find((x) => x.severity === "error")?.message ?? `${platformName(p)} needs a change.`;
}
const zoneShort = (z: string) => (z ? z.split("/").pop()!.replace(/_/g, " ") : "");

function ReviewBody({ review, zone, connections, busy, onBack, onGo }: { review: Review; zone: string; connections: ComposerInit["connections"]; busy: boolean; onBack: () => void; onGo: () => void }) {
  const m = modelFromDraft(review.saved, Object.fromEntries(PLATFORM_IDS.map((p) => [p, connections[p] !== null])) as Record<PlatformId, boolean>);
  const pl = postable(m);
  const co = copyOnly(m);
  const lo = leftOut(m);
  const w = review.kind === "now" || !review.when ? "right now" : `${review.when.date} ${review.when.time} (${zone})`;
  return (
    <>
      <div className="dlg-head">
        <div>
          <h3 id="rvTitle">This is exactly what goes out</h3>
          <p>{review.kind === "now" ? "Posting now" : `Scheduled for ${w}`}. Nothing else is posted.</p>
        </div>
      </div>
      <div className="dlg-body">
        {pl.map((p) => (
          <div key={p} className="out-item">
            <div>
              <b>{platformName(p)}</b>
              <small>{connections[p]?.label ? `@${connections[p]!.label.replace(/^@/, "")}` : ""} · {w}</small>
              <div className="t">{m.tabs[p].body}</div>
            </div>
          </div>
        ))}
        {co.length || lo.length ? (
          <p className="out-not">
            {co.length ? `Not sent: ${nameList(co)} (you copy the text yourself). ` : ""}
            {lo.length ? `Switched off: ${nameList(lo)}.` : ""}
          </p>
        ) : null}
      </div>
      <div className="dlg-foot">
        <button type="button" className="btn btn-ghost" onClick={onBack} disabled={busy}>Back to editing</button>
        <button type="button" className="btn btn-primary" onClick={onGo} disabled={busy} autoFocus>{review.kind === "now" ? "Post now" : "Schedule it"}</button>
      </div>
    </>
  );
}
