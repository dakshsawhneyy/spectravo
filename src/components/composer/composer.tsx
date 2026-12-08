"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { copyIntoNewPostAction, discardDraftAction, moveDraftAction, saveDraftAction, switchSameAction } from "@/app/compose-actions";
import { Buddy, Face, type ArtKey } from "@/components/sv/art";
import { Icon, PIcon } from "@/components/sv/icons";
import { Autosave, type AutosaveSnapshot, type SavePayload, type WireDraft } from "@/lib/autosave";
import {
  blockers, copyOnly, countersOf, departed, editTab, emptyModel, fixWords, followers, hasAnyText, isDraftTab, leftOut, modelFromDraft, nameList, overBy,
  ownTextTabs, perPlatformOn, platformName, postable, relink, setMain, toPayload, toggleIncluded, toggleStep, writeOwnVersion, type ComposerModel,
} from "@/lib/composer-model";
import {
  explainNothingToSend, HOWTO_COOKIE, HOWTO_STEPS, TEXT_TOGGLE, needsReconnect, notSentBits, platformStatus, reconnectBlocked, oneTextQuestion, CONNECTABLE_NOW, type Blocked, type PlatformStatus,
} from "@/lib/platform-status";
import { connectHref, draftPath } from "@/lib/return-path";
import { foldSettled, revealDelta } from "@/lib/reveal-box";
import { checkScheduleWindow, isValidTimeZone, resolveLocalTime, wallInZone } from "@/lib/schedule-time";
import { PLATFORM_IDS, type PlatformId } from "@/platforms/rules/common";
import type { CounterState } from "@/platforms/rules/counter";
import { countGraphemes, xCost, xCostLines } from "@/platforms/rules";
import { escapedCount } from "@/platforms/rules/linkedin";
import { linksIn } from "@/platforms/rules/preview";
import { Modal, useDebounced } from "./modal";
import { Picker, type When } from "./picker";
import { PreviewCard } from "./preview-card";

// The composer screen (M4 slices S3b-safety + S4a + S5a UI, composer-v2.1 look). The rules are NOT in here:
//   typing rules ........ src/lib/composer-model.ts      autosave ........ src/lib/autosave.ts
//   counters/previews ... src/platforms/rules/*          scheduling ...... moveToScheduled (server action)
// What this file does: draw it, and wire the buttons. Three fixes of v2.1 live in how it is drawn:
//   1. where typing goes is said out loud (the "Typing here changes ..." lines);
//   2. nothing reflows while you type: every box has a fixed height and every message has a reserved slot;
//   3. focus mode: while one place is edited the others fold into small rows (Esc, click outside, or "Show all").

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

const STATUS_WORDS: Record<string, string> = {
  scheduled: "Already scheduled",
  publishing: "Sending now",
  published: "Already live",
  failed: "Failed",
  cancelled: "Cancelled",
  missed: "Missed",
};

type Toast = { id: number; msg: string; face: ArtKey; action?: { label: string; run: () => void }; out: boolean };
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
  const [active, setActive] = useState<PlatformId>(() => (init.draft ? (PLATFORM_IDS.find((p) => isDraftTab(model.tabs[p])) ?? "bluesky") : "bluesky"));
  const [focus, setFocus] = useState<PlatformId | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [confirm, setConfirm] = useState<"discard" | "same" | null>(null); // "same" = the question when the switch goes OFF and platforms have their own text
  const [dockNote, setDockNote] = useState("");
  const [shaking, setShaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState<Partial<Record<PlatformId, boolean>>>({});
  const [follow, setFollow] = useState<Record<PlatformId, number>>({ bluesky: 0, x: 0, linkedin: 0, threads: 0 });
  const [entered, setEntered] = useState(false);
  const [pkOpen, setPkOpen] = useState(false);
  const [focusReq, setFocusReq] = useState(0);
  const [navReq, setNavReq] = useState(0);
  const [when, setWhen] = useState<When | null>(null);
  const [howTo, setHowTo] = useState(init.showHowTo);
  const [blocked, setBlocked] = useState<Blocked | null>(null);
  const toastId = useRef(0);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stageRef = useRef<HTMLElement>(null);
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
  useEffect(() => {
    const t = setTimeout(() => setEntered(true), 1400);
    return () => clearTimeout(t);
  }, []);

  // ---- derived -----------------------------------------------------------------------------------------------------
  // Counters and previews follow the typing 150 ms late (design N1): the box itself never waits.
  const slow = useDebounced(model, 150);
  const counters = useMemo(() => countersOf(slow), [slow]);
  const pl = postable(model);
  const co = copyOnly(model);
  const lo = leftOut(model);
  const gone = departed(model);
  const blocks = blockers(slow, counters);
  const feeders = followers(model);
  const on = perPlatformOn(model); // S-106: the switch "Write differently for each platform" follows the data
  const tab = model.tabs[active];
  const activeDraft = isDraftTab(tab);
  const hasText = hasAnyText(model);
  const unsaved = ["dirty", "saving", "offline", "blocked"].includes(snap.status);
  const nothingLeft = pl.length === 0 && gone.length > 0;
  const who = init.who;
  const statuses = useMemo(
    () => Object.fromEntries(PLATFORM_IDS.map((p) => [p, platformStatus(p, init.connections[p], model.tabs[p])])) as Record<PlatformId, PlatformStatus>,
    [init.connections, model.tabs],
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
  const toast = useCallback((msg: string, face: ArtKey = "post", action?: Toast["action"]) => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-1), { id, msg, face, action, out: false }]);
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
    toast("Bluesky is connected. Your draft is just as you left it.", "scheduled");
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

  // ---- focus mode ----------------------------------------------------------------------------------------------------
  const selectPlatform = (id: PlatformId, intoText: boolean) => {
    setActive(id);
    if (intoText) {
      setFocus(id);
      setFocusReq((n) => n + 1); // the effect below puts the cursor in that platform's own box once it has re-drawn
    }
  };
  useEffect(() => {
    if (focusReq === 0) return;
    const ta = tabRef.current;
    if (!ta) return;
    // S-108 F1: focus WITHOUT the browser's own scroll (the per-platform part is still opening, so it would scroll to a clipped box),
    // wait until it has opened, then scroll so the whole box is on screen and clear of the bottom dock.
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(ta.value.length, ta.value.length);
    let cancelled = false;
    const rm = reduced();
    // While the part opens above the cards (phone), the browser would scroll DOWN to keep the clicked card still, and then we scroll back up:
    // a 1300 px swing. Switch that off until our own scroll is done.
    const root = document.documentElement;
    root.style.overflowAnchor = "none";
    const restore = () => {
      root.style.overflowAnchor = "";
    };
    void foldSettled(document.getElementById("fold"), {
      reducedMotion: rm,
      nextFrame: (fn) => requestAnimationFrame(() => fn()),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    }).then(() => {
      if (cancelled || !ta.isConnected) return;
      const dock = document.getElementById("dockWrap");
      const floats = !!dock && /^(sticky|fixed)$/.test(getComputedStyle(dock).position);
      const r = ta.getBoundingClientRect();
      const dy = revealDelta({ top: r.top, bottom: r.bottom }, window.innerHeight, floats && dock ? dock.getBoundingClientRect().top : null);
      if (dy !== 0) window.scrollBy({ top: dy, behavior: rm ? "auto" : "smooth" });
      setTimeout(restore, rm ? 0 : 900);
    });
    return () => {
      cancelled = true;
      restore();
    };
  }, [focusReq]);
  useEffect(() => {
    if (navReq === 0) return;
    (document.querySelector(`.plat[data-p="${active}"]`) as HTMLElement | null)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only an arrow-key move asks for this
  }, [navReq]);
  const focusId = focus && on ? active : null; // focus always follows the platform you are editing (and only exists while the per-platform boxes are showing)
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).isConnected) return; // the button that was clicked is already gone (the one-click fix): not a click "outside"
      if (focus && !(e.target as HTMLElement).closest(".work, .toasts, dialog")) setFocus(null);
      if (pkOpen && !(e.target as HTMLElement).closest(".when")) setPkOpen(false);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [focus, pkOpen]);

  // the stage keeps the height it has with all four cards, so entering focus mode never pulls the dock up (desktop only)
  useEffect(() => {
    const lock = () => {
      const st = stageRef.current;
      if (!st) return;
      st.style.minHeight = "";
      if (window.innerWidth <= 980 || focus) return;
      st.style.minHeight = `${Math.ceil(st.getBoundingClientRect().height)}px`;
    };
    let t: ReturnType<typeof setTimeout>;
    const onResize = () => {
      clearTimeout(t);
      t = setTimeout(lock, 160);
    };
    (document.fonts?.ready ?? Promise.resolve()).then(() => requestAnimationFrame(lock));
    window.addEventListener("resize", onResize);
    window.addEventListener("load", lock);
    return () => {
      clearTimeout(t);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("load", lock);
    };
  }, [focus]);

  // ---- typing ------------------------------------------------------------------------------------------------------
  const bump = (ids: PlatformId[]) => setFollow((f) => Object.fromEntries(PLATFORM_IDS.map((p) => [p, ids.includes(p) ? f[p] + 1 : f[p]])) as Record<PlatformId, number>);
  const onMainInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const ta = e.target;
    const next = setMain(model, ta.value);
    update(next);
    if (ta.selectionStart >= ta.value.length - 1) bump(followers(next));
  };
  const onTabInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const ta = e.target;
    const r = editTab(model, active, ta.value);
    update(r.model);
    if (ta.selectionStart >= ta.value.length - 1) bump([active]);
  };

  // ---- the switch --------------------------------------------------------------------------------------------------
  // ON is free. OFF asks first when a place has its own text (the question, then the server replaces it); with nothing to replace it just goes OFF.
  const onToggle = (wantOn: boolean) => {
    if (busy || wantOn === on) return;
    setFocus(null);
    const step = toggleStep(model, wantOn);
    if (step.kind === "confirm") {
      setConfirm("same");
      return;
    }
    update(step.model);
  };
  // The one-click fix on a preview: turn the switch ON (nothing is cut) and put the cursor in that platform's own box.
  const writeVersion = (p: PlatformId) => {
    const r = writeOwnVersion(model, p);
    update(r.model);
    selectPlatform(r.platform, true);
  };
  const confirmSame = async () => {
    setConfirm(null);
    setBusy(true);
    try {
      const f = await autosave.flush(); // the server replaces text it has SAVED, so save what is on screen first
      if (!f.ok || !f.draft) {
        refuse(f.ok ? "Write something first." : `Not changed: ${f.message}`);
        return;
      }
      const r = await switchSameAction({ postId: f.draft.postId, seenRevision: f.draft.revision, confirmReplace: true });
      if (!r.ok) {
        refuse(r.message);
        return;
      }
      const next = modelFromDraft(r.draft, connectedMap);
      next.mode = "same";
      setModelState(next);
      autosave.adopt(r.draft, toPayload(next));
      toast("Done. Every platform now uses the main text.", "post");
    } finally {
      setBusy(false);
    }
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
        else refuse('Nothing is switched on to send. Use "Send to this platform" on a card.');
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
        setActive(bad[0]);
        refuse(
          `${bad.map((p) => blockerText(p, sc[p])).join(" ")} Nothing is scheduled until ${bad.length > 1 ? "they fit" : "it fits"}.` +
            (on ? "" : ` Shorten the main text, or use “Write a shorter ${platformName(bad[0])} version” on its preview.`),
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
      if (first) setActive(first);
      refuse(r.message + ("offerFitEach" in r && r.offerFitEach && !on ? ` Shorten the main text, or turn on “${TEXT_TOGGLE.label}” to shorten that platform only.` : ""));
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
      if (e.key === "Escape") {
        if (pkOpen) setPkOpen(false);
        else if (focus && !open) setFocus(null);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.isComposing && !open && !nothingLeft) {
        e.preventDefault();
        void go("later");
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  // ---- words for each place --------------------------------------------------------------------------------------
  const conn = (p: PlatformId) => init.connections[p];
  const accountOf = (p: PlatformId) => {
    const c = conn(p);
    if (!c) return "not connected";
    return p === "linkedin" ? c.label : `@${c.label.replace(/^@/, "")}`;
  };
  const noteFor = (p: PlatformId, text: string): string => {
    // S-099 (N5): while X cannot be posted to, a price under "Spectravo cannot post to X yet" reads like a charge. Show it once X is connectable.
    if (p === "x") return CONNECTABLE_NOW.x ? xCostLines(xCost(text)).short : "";
    const hasLink = linksIn(text).length > 0;
    if (p === "bluesky") return hasLink ? "Links are plain text on Bluesky for now." : "";
    if (p === "linkedin") return "No link card on LinkedIn for API posts.";
    return hasLink ? "The first link becomes the preview." : "";
  };

  const c = counters[active];
  const editorNotes = (() => {
    const text = slow.tabs[active].body;
    const out: string[] = [];
    if (active === "x" && CONNECTABLE_NOW.x) {
      const l = xCostLines(xCost(text));
      out.push(l.price, l.source);
    }
    if (active === "bluesky" && linksIn(text).length > 0) out.push("Links are plain text on Bluesky for now.");
    if (active === "linkedin") {
      out.push("LinkedIn shows no link card for API posts.");
      const esc = escapedCount(text);
      if (text.trim() && esc > c.used) out.push(`About ${fmtN(esc)} after escaping reserved characters.`);
    }
    if (active === "threads" && linksIn(text).length > 0) out.push("The first link becomes the preview.");
    return out;
  })();

  const feedsText =
    feeders.length === PLATFORM_IDS.length && gone.length === 0
      ? "Typing here changes all four platforms"
      : feeders.length
        ? `Typing here changes ${nameList(feeders)}`
        : "Typing here changes nothing: every platform has its own text";
  const onlyText = !activeDraft
    ? `${platformName(active)} already left, so its text can no longer change here.`
    : tab.linked
      ? `Typing here changes only ${platformName(active)}, and it stops following the main text.`
      : `Typing here changes only ${platformName(active)}. The main box no longer touches it.`;

  const mainChars = countGraphemes(model.main);
  const mainLocked = pl.length === 0 && gone.length > 0 && !PLATFORM_IDS.some((p) => isDraftTab(model.tabs[p]));

  // ---- the buddy ---------------------------------------------------------------------------------------------------
  const mood = ((): { art: ArtKey; tag: string; msg: string; ink: string } => {
    if (snap.status === "conflict") return { art: "unsure", tag: "Changed elsewhere", msg: "This draft was changed in another tab. Choose which version to keep.", ink: "unsure" };
    if (snap.status === "gone") return { art: "unsure", tag: "Draft gone", msg: "This draft was discarded somewhere else. Your text is still here.", ink: "unsure" };
    if (snap.status === "offline") return { art: "unsure", tag: "Not saved yet", msg: "I cannot reach Spectravo. Your text is safe on this screen and I keep trying.", ink: "unsure" };
    if (gone.length > 0) return { art: "scheduled", tag: "Already out", msg: `${nameList(gone)} ${gone.length > 1 ? "have" : "has"} already left. Typing here does not change ${gone.length > 1 ? "them" : "it"}.`, ink: "scheduled" };
    if (!hasText) return { art: "post", tag: "Draft", msg: "Write the idea. Nothing is sent until you press a button.", ink: "draft" };
    if (pl.length === 0) return { art: "unsure", tag: "Nowhere to go", msg: conn("bluesky") ? "Nothing is switched on to send. Use \"Send to this platform\" on a card." : "Connect Bluesky to send this. X, LinkedIn and Threads can only be copied for now.", ink: "unsure" };
    if (blocks.length) {
      const b = blocks[0];
      return { art: "unsure", tag: `Not sure about ${platformName(b)}`, msg: `${blockerText(b, counters[b])} Fix it, or leave it out today.`, ink: "unsure" };
    }
    return { art: "post", tag: "Draft", msg: "Looks good. Nothing is sent until you press a button.", ink: "draft" };
  })();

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

  // ---- banners (reserved space while any is showing) -------------------------------------------------------------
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

  // ---- the check slot (reserved; S5b's suggestions will use it) --------------------------------------------------
  const fitSlot = (() => {
    if (!activeDraft) {
      return <div className="fit-idle"><span className="eyebrow"><Icon id="fit" />Check</span><span>This platform already left, so its text can no longer change.</span></div>;
    }
    const probs = c.problems;
    if (hasText && probs.length > 0 && tab.body.trim()) {
      const err = probs.some((x) => x.severity === "error");
      return (
        <div className={`notice ${err ? "fail" : "warn"}`}>
          <Face art="unsure" size={44} />
          <div>
            <b>{err ? `${platformName(active)} needs a change.` : `Worth knowing for ${platformName(active)}.`}</b>
            {probs.map((p) => <div key={p.code}>{p.message}</div>)}
            {err && !tab.connected ? <div>This platform is not sent, so it does not stop the others from going out.</div> : null}
          </div>
        </div>
      );
    }
    return (
      <div className="fit-idle">
        <span className="eyebrow"><Icon id="fit" />Check</span>
        <span>{!tab.body.trim() ? "Nothing to check yet." : "Fits. This goes out as written."}</span>
      </div>
    );
  })();

  // ---- the dock ----------------------------------------------------------------------------------------------------
  const goesB = pl.length ? `Goes to ${nameList(pl)}` : nothingLeft ? "Already scheduled" : "Goes nowhere yet";
  const goesBits: string[] = notSentBits(model);
  const whenLabel = when ? `${when.date} ${when.time}` : "Pick a time";
  const whenNice = (() => {
    if (!when) return "Pick a time";
    const d = new Date(`${when.date}T12:00:00`);
    const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${DOW[d.getDay()]} ${d.getDate()} ${MON[d.getMonth()]}, ${when.time}`;
  })();
  void whenLabel;

  const cardText = (p: PlatformId) => slow.tabs[p].body;

  return (
    <>
      <section className="hero" aria-labelledby="h1">
        <h1 className="big" id="h1">Say it <em>once.</em></h1>
        <p className="lede">Write the idea once. You check how it looks in each platform, then it goes out.</p>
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

      <div className="work">
        {/* ============ composer ============ */}
        <section className="card composer" id="composer" data-focus={String(!!focusId)} aria-label="Composer">
          <div className="peek" aria-live="polite">
            <div className="bubble" id="bubble"><span className="tag" style={{ color: `var(--st-${mood.ink}-ink)` }}>{mood.tag}</span>{mood.msg}</div>
            <BuddyClip art={mood.art} />
          </div>

          <div className="card-head">
            <span className="tile"><Icon id="pencil" /></span>
            <div><h2>Your idea</h2><p>Write it once. Every platform starts from this text.</p></div>
            <span className="sp" />
            <span className="saved" id="saved" role="status" data-status={snap.status}>
              <i style={badge.dot ? { background: badge.dot, boxShadow: "none" } : undefined} />
              <span>{badge.text}</span>
            </span>
          </div>

          <div className="banners" id="banners" data-reserve={String(banners.length > 0)}>{banners}</div>

          <div className="field">
            <label className="field-label" htmlFor="main">
              <span className="fl-l"><span>What do you want to say?</span><span className="feeds" id="mainFeeds" data-n={String(feeders.length)} title={feedsText}>{feedsText}</span></span>
              <span className="num" id="mainCount">{mainChars ? `${fmtN(mainChars)} characters` : "\u00A0"}</span>
            </label>
            <textarea
              ref={mainRef}
              className="textbox"
              id="main"
              rows={6}
              spellCheck
              placeholder="What did you build today?"
              value={model.main}
              readOnly={busy || mainLocked}
              onChange={onMainInput}
              onFocus={() => setFocus(null)}
            />
          </div>

          {/* S-106: the ONE switch. A real checkbox with role="switch": Tab reaches it, Space flips it, the screen reader says "on" / "off" and reads the line below. */}
          <div className="tmode" data-testid="text-toggle" data-on={String(on)}>
            <label className="ps-send" data-disabled={String(busy)}>
              <input
                type="checkbox"
                role="switch"
                id="perPlatform"
                data-testid="per-platform-switch"
                checked={on}
                aria-describedby="perPlatformLine"
                onChange={(e) => onToggle(e.target.checked)}
              />
              <span className="ps-track" aria-hidden="true"><i /></span>
              <span className="ps-text">{TEXT_TOGGLE.label}</span>
            </label>
            <p className="tmode-line" id="perPlatformLine">{TEXT_TOGGLE.line}</p>
          </div>

          {/* the per-platform part: always drawn, closed (and inert: not reachable by Tab) while the switch is OFF, so nothing above it moves when it opens */}
          <div className="fold" id="fold" data-open={String(on)} inert={!on}>
            <div>
              <div className="perplat" data-testid="per-platform">
                <p className="perplat-hook" data-testid="hook">{TEXT_TOGGLE.hook}</p>

          <div className="field">
            <div className="field-label">
              <span id="platsLabel">{TEXT_TOGGLE.pick}</span>
              <span id="platsHint" />
            </div>
            <div
              className="plats"
              id="plats"
              role="tablist"
              aria-labelledby="platsLabel"
              data-focus={String(!!focusId)}
              onKeyDown={(e) => {
                const i = PLATFORM_IDS.indexOf(active);
                if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) return;
                e.preventDefault();
                const n = e.key === "Home" ? 0 : e.key === "End" ? 3 : (i + (e.key === "ArrowRight" ? 1 : 3)) % 4;
                setActive(PLATFORM_IDS[n]);
                setNavReq((x) => x + 1);
              }}
            >
              {PLATFORM_IDS.map((p) => {
                const t = model.tabs[p];
                const cs = counters[p];
                const left = !t.included && isDraftTab(t);
                const over = overBy(cs);
                const dep = !isDraftTab(t);
                const sub = dep ? (STATUS_WORDS[t.status] ?? t.status) : left ? "Left out today" : over ? `Over by ${fmtN(over)}` : cs.level === "blocked" ? "Needs a change" : !t.linked ? "Own words" : "Follows main text";
                const bad = !left && !dep && (over > 0 || cs.level === "blocked");
                return (
                  <div
                    key={p}
                    className={`plat${left ? " leftout" : ""}`}
                    role="tab"
                    tabIndex={active === p ? 0 : -1}
                    data-p={p}
                    aria-selected={active === p}
                    aria-label={`${platformName(p)}, ${fmtN(cs.used)} of ${fmtN(cs.limit)}${over ? `, over by ${fmtN(over)}` : ""}${t.connected ? "" : ", not sent"}${dep ? `, ${sub.toLowerCase()}` : ""}`}
                    onClick={() => selectPlatform(p, true)}
                    onKeyDown={(e) => {
                      if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
                        e.preventDefault();
                        selectPlatform(p, true);
                      }
                    }}
                  >
                    <span className="ptile"><PIcon id={p} /></span>
                    <span style={{ minWidth: 0 }}>
                      <span className="pname">{platformName(p)}{t.connected ? null : <span className="copy-only">{statuses[p].kind === "connect" ? "Not connected" : "Coming soon"}</span>}</span>
                      <span className={`psub${bad ? " over" : ""}`} style={{ display: "block" }}>{sub}{!t.linked && !left && !bad && !dep ? <span className="edited-dot" aria-hidden="true" /> : null}</span>
                    </span>
                    <span className={`ring ${left || dep ? "idle" : bad ? "over" : cs.used / cs.limit > 0.9 ? "warn" : ""}`} aria-hidden="true">
                      <RingSvg ratio={cs.limit ? cs.used / cs.limit : 0} />
                      <b>{cs.used >= 1000 ? `${(cs.used / 1000).toFixed(1)}k` : cs.used}</b>
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

              <div className="editor" id="editor">
                <div className="ed-head">
                  <h3 id="edTitle">{platformName(active)} version</h3>
                  <span style={{ display: "contents" }}>
                    {activeDraft ? (tab.linked ? <span className="pill linked">Follows main text</span> : <span className="pill edited">Edited</span>) : <span className="pill">{STATUS_WORDS[tab.status] ?? tab.status}</span>}
                    {tab.connected ? null : <span className="pill copy">{statuses[active].kind === "connect" ? "Not connected" : "Coming soon"}</span>}
                  </span>
                </div>
                <p className="ed-only" id="edOnly">{onlyText}</p>
                <textarea
                  ref={tabRef}
                  className="textbox sm"
                  id="tabText"
                  rows={5}
                  aria-label={`Version for ${platformName(active)}`}
                  value={tab.body}
                  readOnly={busy || !activeDraft}
                  onChange={onTabInput}
                  onFocus={() => {
                    if (focus !== active) setFocus(active);
                  }}
                  onPointerDown={() => {
                    if (!focus) setFocus(active);
                  }}
                />
                <div className="ed-meta">
                  <span id="edConn">
                    {statuses[active].kind === "ready" || statuses[active].kind === "left_out" ? `Connected as ${accountOf(active)}` : statuses[active].line}
                  </span>
                  <span className={`count num${isOver(c) ? " over" : ""}`} id="edCount">
                    {fmtN(c.used)} / {fmtN(c.limit)}{isOver(c) ? ` · over by ${fmtN(overBy(c))}` : ""}
                  </span>
                </div>
                <div className="ed-bar">
                  <span style={{ display: "contents" }}>
                    {activeDraft && !tab.linked ? <button type="button" className="link-btn" onClick={() => update(relink(model, active))}>Match main text</button> : null}
                    {activeDraft && tab.connected ? (
                      <button type="button" className="link-btn" onClick={() => update(toggleIncluded(model, active))}>
                        {tab.included ? `Leave ${platformName(active)} out today` : `Add ${platformName(active)} back`}
                      </button>
                    ) : null}
                    {activeDraft && !tab.connected ? (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => {
                          void navigator.clipboard?.writeText(tab.body).catch(() => {});
                          setCopied((x) => ({ ...x, [active]: true }));
                          toast(`Copied, not posted. Paste it into ${platformName(active)} yourself.`, "post");
                        }}
                      >
                        Copy this version
                      </button>
                    ) : null}
                  </span>
                  <span style={{ display: "contents" }}>{focus ? <button type="button" className="link-btn" onClick={() => setFocus(null)}>Show all platforms</button> : null}</span>
                </div>
                <div className="fit-slot" id="fitBox">{fitSlot}</div>
                <div className="ed-notes" id="edNotes">{editorNotes.map((n) => <p key={n}>{n}</p>)}</div>
              </div>
              </div>
            </div>
          </div>

          <div className="discard-row">
            <span>Drafts save as you type. Nothing is sent until you press a button.</span>
            {/* always drawn, only hidden: when the first character arrives the row must not grow (0 px movement) */}
            {(() => {
              const can = (postId || hasText) && !PLATFORM_IDS.some((p) => !isDraftTab(model.tabs[p]));
              return (
                <button type="button" className="link-btn btn-danger-ghost" onClick={() => setConfirm("discard")} disabled={busy} style={can ? undefined : { visibility: "hidden" }} tabIndex={can ? 0 : -1} aria-hidden={!can}>Discard draft</button>
              );
            })()}
          </div>
        </section>

        {/* ============ stage ============ */}
        <section className="stage" id="stage" ref={stageRef} data-focus={String(!!focusId)} aria-labelledby="stageH">
          <div className="stage-head">
            <div><h2 id="stageH">How it lands</h2><p>The text exactly as it will go, in each platform.</p></div>
            <span className="stage-tags">
              {focusId ? <button type="button" className="stage-tag showall" id="showAll" onClick={() => setFocus(null)}>Show all <kbd>Esc</kbd></button> : null}
              <span className="stage-tag">Approximate preview</span>
            </span>
          </div>
          <div className="cols" id="cols">
            <div className="col a">
              {(["bluesky", "linkedin"] as const).map((p) => cardFor(p))}
              <div className="stage-buddy">
                <Buddy art="post" width={150} />
                <div className="sb-note">
                  <b>{pl.length ? `${pl.length} will post, ${co.length + lo.length} will not` : "Nothing will post yet"}</b>
                  <span>{co.length ? `Not sent: ${nameList(co)}. Copy the text and paste it yourself.` : "Every connected platform gets what you see here."}</span>
                </div>
              </div>
            </div>
            <div className="col b">{(["x", "threads"] as const).map((p) => cardFor(p))}</div>
          </div>
          <p className="stage-foot">Fonts and spacing differ a little from each app. Links are not turned into cards: Spectravo does not fetch pages for you.</p>
        </section>
      </div>

      {/* ============ dock ============ */}
      <div className={`dock-wrap${shaking ? " shake" : ""}`} id="dockWrap" onAnimationEnd={() => setShaking(false)}>
        <div className="dock" role="group" aria-label="Schedule">
          <div className="goes">
            <div className="stack">
              {PLATFORM_IDS.map((p) => {
                const on = pl.includes(p);
                return (
                  <span key={p} className={`ptile${on ? "" : " dashed"}`} title={`${platformName(p)}${on ? "" : model.tabs[p].connected ? (isDraftTab(model.tabs[p]) ? " (switched off)" : " (already out)") : " (not sent)"}`}>
                    <PIcon id={p} />
                  </span>
                );
              })}
            </div>
            <div className="goes-text"><b id="goesB">{goesB}</b><span id="goesS">{goesBits.join(" · ") || "Nothing is posted until you press a button"}</span></div>
          </div>
          <div className="when">
            <button type="button" className="when-btn" id="whenBtn" aria-haspopup="dialog" aria-expanded={pkOpen} aria-controls="picker" onClick={() => setPkOpen((o) => !o)} disabled={nothingLeft}>
              <span className="ic"><Icon id="cal" /></span>
              <span><small>When</small><b id="whenText">{when ? `${whenNice} ${zoneShort(zone)}` : "Pick a time"}</b></span>
            </button>
            {pkOpen && when ? <Picker value={when} zone={zone} onChange={setWhen} onDone={() => { setPkOpen(false); document.getElementById("whenBtn")?.focus(); }} /> : null}
          </div>
          <div className="acts" id="dockActs">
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
                <button type="button" className="btn btn-ghost" onClick={() => void go("now")} disabled={busy}>Post now</button>
                <button type="button" className="btn btn-primary" onClick={() => void go("later")} disabled={busy}><Icon id="clock" />Schedule</button>
              </>
            )}
          </div>
        </div>
        <p className="dock-note" id="dockNote" role="status">{dockNote}</p>
      </div>

      {/* ============ dialogs and toasts ============ */}
      <Modal open={!!review} onClose={() => (busy ? undefined : setReview(null))} labelledBy="rvTitle">
        {review ? <ReviewBody review={review} zone={zone} connections={init.connections} who={who} busy={busy} onBack={() => setReview(null)} onGo={() => void confirmGo()} /> : null}
      </Modal>
      <Modal open={blocked !== null} onClose={() => setBlocked(null)} labelledBy="blTitle">
        {blocked ? (
          <>
            <div className="dlg-head" data-testid="blocked-dialog" data-kind={blocked.kind}>
              <Face art="unsure" size={64} />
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
        {(() => {
          const q = oneTextQuestion(ownTextTabs(model).map(platformName));
          return (
            <>
              <div className="dlg-head" data-testid="one-text-dialog">
                <Face art="unsure" size={64} />
                <div>
                  <h3 id="cfTitle">{q.title}</h3>
                  <p>{q.body}</p>
                </div>
              </div>
              <div className="dlg-body" />
              <div className="dlg-foot">
                {/* the safe answer holds the cursor: Enter keeps the texts */}
                <button type="button" className="btn btn-ghost" autoFocus data-autofocus data-testid="keep-separate" onClick={() => setConfirm(null)}>{q.keep}</button>
                <button type="button" className="btn btn-primary" data-testid="use-one-text" onClick={() => void confirmSame()}>{q.use}</button>
              </div>
            </>
          );
        })()}
      </Modal>
      <Modal open={confirm === "discard"} onClose={() => setConfirm(null)} labelledBy="dcTitle">
        <div className="dlg-head">
          <Face art="unsure" size={64} />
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
            <Face art={t.face} size={34} />
            <span>{t.msg}</span>
            {t.action ? <button type="button" className="toast-act" onClick={t.action.run}>{t.action.label}</button> : null}
          </div>
        ))}
      </div>
    </>
  );

  function cardFor(p: PlatformId) {
    const t = model.tabs[p];
    const dep = !isDraftTab(t);
    return (
      <PreviewCard
        key={p}
        platform={p}
        name={platformName(p)}
        account={accountOf(p)}
        who={who.name}
        initials={who.initials}
        text={cardText(p)}
        counter={counters[p]}
        connected={t.connected}
        left={!t.included && !dep}
        edited={!t.linked}
        departedLabel={dep ? (STATUS_WORDS[t.status] ?? t.status) : null}
        compact={!!focusId && focusId !== p}
        active={active === p}
        note={noteFor(p, cardText(p))}
        copied={!!copied[p]}
        followEnd={follow[p]}
        index={PLATFORM_IDS.indexOf(p)}
        enter={!entered}
        status={statuses[p]}
        editable={on}
        fix={!on ? fixWords(model, p, counters[p]) : null}
        onFix={() => writeVersion(p)}
        connectHref={connectHref(draftPath(postId))}
        onConnect={(e) => {
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // new tab / window: let the link work as a link
          e.preventDefault();
          void goConnect();
        }}
        onToggleSend={() => update(toggleIncluded(model, p))}
        onSelect={() => selectPlatform(p, true)}
        onCopy={() => {
          void navigator.clipboard?.writeText(t.body).catch(() => {});
          setCopied((x) => ({ ...x, [p]: true }));
          toast(`Copied, not posted. Paste it into ${platformName(p)} yourself.`, "post");
        }}
      />
    );
  }
}

const isOver = (c: { used: number; limit: number }) => c.used > c.limit;
/** "X is over by 15." or, when it is not about length, the platform's own reason ("Threads allows 5 different links ..."). */
function blockerText(p: PlatformId, c: CounterState): string {
  const n = overBy(c);
  if (n > 0) return `${platformName(p)} is over by ${fmtN(n)}.`;
  return c.problems.find((x) => x.severity === "error")?.message ?? `${platformName(p)} needs a change.`;
}
const zoneShort = (z: string) => (z ? z.split("/").pop()!.replace(/_/g, " ") : "");

function RingSvg({ ratio }: { ratio: number }) {
  return (
    <svg viewBox="0 0 44 44">
      <circle className="trk" cx="22" cy="22" r="18" />
      <circle className="bar" cx="22" cy="22" r="18" style={{ strokeDashoffset: (113.1 * (1 - Math.min(1, ratio))).toFixed(1) }} />
    </svg>
  );
}

/** The corner buddy: when the mood changes the old one fades out and the new one in (a cross-fade, like the mockup). */
function BuddyClip({ art }: { art: ArtKey }) {
  const [layers, setLayers] = useState<Array<{ key: number; art: ArtKey; out: boolean }>>([{ key: 0, art, out: false }]);
  const seq = useRef(0);
  const shown = useRef(art);
  useEffect(() => {
    if (shown.current === art) return;
    shown.current = art;
    const key = ++seq.current;
    setLayers((l) => [...l.map((x) => ({ ...x, out: true })), { key, art, out: true }]);
    requestAnimationFrame(() => requestAnimationFrame(() => setLayers((l) => l.map((x) => (x.key === key ? { ...x, out: false } : x)))));
    setTimeout(() => setLayers((l) => l.filter((x) => x.key === key)), 340);
  }, [art]);
  return (
    <div className="buddy-clip" id="buddyClip">
      {layers.map((l) => (
        <Buddy key={l.key} art={l.art} className={`buddy${l.out ? " out" : " bob"}`} width={168} />
      ))}
    </div>
  );
}

function ReviewBody({ review, zone, connections, who, busy, onBack, onGo }: { review: Review; zone: string; connections: ComposerInit["connections"]; who: ComposerInit["who"]; busy: boolean; onBack: () => void; onGo: () => void }) {
  const m = modelFromDraft(review.saved, Object.fromEntries(PLATFORM_IDS.map((p) => [p, connections[p] !== null])) as Record<PlatformId, boolean>);
  const pl = postable(m);
  const co = copyOnly(m);
  const lo = leftOut(m);
  const w = review.kind === "now" || !review.when ? "right now" : `${review.when.date} ${review.when.time} (${zone})`;
  void who;
  return (
    <>
      <div className="dlg-head">
        <Face art={review.kind === "now" ? "retrying" : "scheduled"} size={64} />
        <div>
          <h3 id="rvTitle">This is exactly what goes out</h3>
          <p>{review.kind === "now" ? "Posting now" : `Scheduled for ${w}`}. Nothing else is posted.</p>
        </div>
      </div>
      <div className="dlg-body">
        {pl.map((p) => (
          <div key={p} className="out-item">
            <span className="ptile"><PIcon id={p} /></span>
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

