"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useConfirm } from "@/packages/brand/react/Dialog";
import type { FrameMode } from "@/lib/db/schema";
import { allowAttribute, sandboxAttribute } from "@/lib/artifacts/csp";
import type { RoomElements } from "@/lib/rooms/elements";
import type { FrameAnswer } from "./actions";
import { laterLoad, NO_SIZE, readFrameMessage, sized, STILL_MS, stillThere, type Sizing } from "./frame-messages";

/**
 * An artifact in its sandboxed frame (design §10): the page's half of the sandbox.
 *
 * - **The guard first.** Before it asks for a frame, it puts `frame-src <frame paths>` in the page's
 *   own policy (a `<meta http-equiv>` in the head; policies only ever add up). No browser's Navigation
 *   API runs in an opaque frame, so this is what stops a frame navigating itself: the browser checks the
 *   page's policy before the request leaves.
 * - **A load that is not the page it was given ends it.** The frame's one load is the page it was given.
 *   A later one (it navigated, to its own spent link or to a refused one) or a refused navigation the
 *   guard reports tears it down and reports the version, which is then shown with its scripts off. A
 *   sealed frame also reports a load when its page only moved within itself, so on a later load the frame
 *   is first asked whether the page it was given is still there, and is ended when nothing answers with
 *   the key it was drawn with (`laterLoad`, `stillThere` in ./frame-messages.ts).
 * - **Messages are trusted only from the frame's own window,** from an opaque origin, and only in the
 *   shapes below; anything else is ignored. A link the artifact asks to open is opened only once the
 *   reader says yes, in a new tab with no referrer.
 * - **It is as tall as its content,** so the page scrolls, not the frame (which iOS handles badly), and it
 *   follows the content both ways: taller when a tab opens, shorter when the page is shorter than the frame
 *   it was first drawn in (`sized` in ./frame-messages.ts, between a floor and a ceiling). Content whose
 *   height follows the frame's (`100vh` sections) would chase it without end, so a frame asked to move
 *   again the same way straight after it moved is given a fixed height and scrolls within it instead.
 * - **An app gets a window.** A page that says it is one (`library:window`) is given the screen under
 *   wherever the frame stands, and scrolls within it: its place on the page is measured once and handed
 *   to the stylesheet (`--lib-frame-top`, app/styles/artifacts.css), which does the rest.
 * - **A room's elements are the room's to act on**. A page that is a room is
 *   told what the room holds (`room`) and may name an item to open or hand over a question. Both are heard only
 *   while the reader has just pressed something (the browser's own record of it, where it keeps one), and neither
 *   is done here: `onOpen` gets the name, to look up in the server's list, and `onAsk` gets the words, to put to
 *   the reader before anything is sent. What `onAsk` answers goes back to the frame as two plain values.
 */

/** The reader pressed or typed something a moment ago, as the browser records it; true where a browser keeps no record. */
const justPressed = () => (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive !== false;

type SectionGeometry = { id: string; top: number; height: number };

/** A link the page offers to open: the web, mail or a phone number, never a script or a data URL. */
const openable = (href: string) => {
  try {
    return /^(https?|mailto|tel):$/.test(new URL(href).protocol);
  } catch {
    return false;
  }
};

/** Every frame drawn now, so a refused navigation (which does not say whose) stops them all. */
const live = new Set<(reason: "navigated") => void>();
let violationHeard = false;

function ensureGuard(policy: string): void {
  if (document.head.querySelector(`meta[data-library-frames="${CSS.escape(policy)}"]`)) return;
  const meta = document.createElement("meta");
  meta.httpEquiv = "Content-Security-Policy";
  meta.content = policy;
  meta.dataset.libraryFrames = policy;
  document.head.prepend(meta);
  if (!violationHeard) {
    violationHeard = true;
    document.addEventListener("securitypolicyviolation", (e) => {
      if (e.violatedDirective.startsWith("frame-src")) for (const stop of [...live]) stop("navigated");
    });
  }
}

export interface ArtifactFrameProps {
  title: string;
  /** The page's `frame-src` guard (csp.ts's `frameGuardPolicy`). */
  guard: string;
  /** Asks for a frame (a token is spent by its one use, so every draw asks again). */
  mint: () => Promise<FrameAnswer>;
  /** Reports a frame that tried to leave; not given for a draft. */
  report?: (token: string) => Promise<void>;
  /** The reader fields' values, passed in as the frame opens. */
  reader?: Record<string, string>;
  onSection?: (id: string, visible: boolean) => void;
  /** Asks for a new frame when it changes (the editor's preview). */
  drawKey?: string | number;
  /** A page that is a room: what the room holds, handed in as the frame opens (lib/rooms/elements.ts). */
  room?: RoomElements;
  /** The frame named an item of the room to open. The name is the frame's; which item, and where it is, are the caller's. */
  onOpen?: (item: string) => void;
  /** The frame handed over a question. The caller asks the reader before sending; its answer is told to the frame. */
  onAsk?: (body: string) => Promise<{ ok: boolean; note: string }>;
  /** The colour the page stands on. */
  onTone?: (ground: string) => void;
  /** The reader pressed, typed, wheeled or scrolled inside the frame (at most once a second), which this page cannot see itself. */
  onActive?: () => void;
  /** How the frame is being shown now: still loading, its scripts running, or off (static, stopped, failed), where its elements do nothing. */
  onRunning?: (state: "loading" | "running" | "off") => void;
}

type State = { phase: "loading" } | { phase: "shown"; src: string; token: string; mode: FrameMode } | { phase: "stopped"; /** It stays stopped: nothing is drawn in its place. */ kept?: boolean } | { phase: "failed"; message: string };

export function ArtifactFrame({ title, guard, mint, report, reader, onSection, drawKey, room, onOpen, onAsk, onTone, onActive, onRunning }: ArtifactFrameProps) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [state, setState] = useState<State>({ phase: "loading" });
  const [height, setHeight] = useState<number | null>(null);
  const [scrolls, setScrolls] = useState(false);
  /** The page said it is an app: a frame the size of the screen, scrolling within itself. */
  const [windowed, setWindowed] = useState<number | null>(null);
  const [visible, setVisible] = useState<string[]>([]);
  const [redraw, setRedraw] = useState(0);
  /** Stopped for trying to leave its frame. Outlives the redraw with scripts off (the page's own notice, from the flag, then says why). */
  const [halted, setHalted] = useState(false);
  /** The same, for the frame asked for after a stop: read as its answer arrives. */
  const haltedNow = useRef(false);
  const confirm = useConfirm();
  const props = useRef({ mint, report, reader, onSection, room, onOpen, onAsk, onTone, onActive, onRunning });
  props.current = { mint, report, reader, onSection, room, onOpen, onAsk, onTone, onActive, onRunning };
  // A frame drawn again, or stopped, shows no section: whoever counts them is told so, not left on the last.
  const none = useCallback(
    () =>
      setVisible((was) => {
        for (const id of was) props.current.onSection?.(id, false);
        return was.length ? [] : was;
      }),
    [],
  );
  /** One question at a time is put to the reader: a frame that hands over more while one is open is not heard. */
  const asking = useRef(false);
  const running = state.phase === "loading" ? "loading" : state.phase === "shown" && state.mode === "scripts" ? "running" : "off";
  useEffect(() => props.current.onRunning?.(running), [running]);
  /** This frame's loads, and its teardown: set as the frame is drawn, before it can load. */
  const loads = useRef(0);
  const stopRef = useRef<() => void>(() => {});
  /** The key this frame was drawn with (its `name`), and the questions put to it that it has not answered yet. */
  const key = useRef("");
  const asked = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const grown = useRef<Sizing>(NO_SIZE);
  /** Section geometry from the frame, and the recompute that reads the window's scroll against it. */
  const geometry = useRef<SectionGeometry[]>([]);
  const childScroll = useRef(0);

  // Something else drawn (another version, a changed draft): the stop was about what came before.
  useEffect(() => {
    haltedNow.current = false;
    setHalted(false);
  }, [guard, drawKey]);

  useEffect(() => {
    let cancelled = false;
    ensureGuard(guard);
    setState({ phase: "loading" });
    setHeight(null);
    setScrolls(false);
    setWindowed(null);
    none();
    geometry.current = [];
    props.current.mint().then(
      (answer) => {
        if (cancelled) return;
        if ("error" in answer) return setState({ phase: "failed", message: answer.error });
        // Only a report from someone who can edit the page switches its scripts off (lib/artifacts/frames.ts). To anyone
        // else the frame asked for after a stop comes back with its scripts on: drawn, it would leave again, be stopped
        // and reported again, without end. It stays stopped.
        if (haltedNow.current && answer.mode === "scripts") return setState({ phase: "stopped", kept: true });
        // A key of its own for each frame drawn, which only the Library's runtime inside it ever reads.
        key.current = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
        setState({ phase: "shown", ...answer });
      },
      () => !cancelled && setState({ phase: "failed", message: "Could not show this interactive page." }),
    );
    return () => void (cancelled = true);
  }, [guard, drawKey, redraw]);

  useEffect(() => {
    if (state.phase !== "shown") return;
    let stopped = false;
    loads.current = 0;
    grown.current = NO_SIZE;
    childScroll.current = 0;
    const forget = () => {
      for (const timer of asked.current.values()) clearTimeout(timer);
      asked.current.clear();
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      forget();
      live.delete(stop);
      ref.current?.removeAttribute("src");
      geometry.current = [];
      none();
      setState({ phase: "stopped" });
      haltedNow.current = true;
      setHalted(true);
      const send = props.current.report;
      // Reported, then drawn again: the version is now served with its scripts off. A draft is not redrawn.
      if (send && state.mode === "scripts") void send(state.token).finally(() => setRedraw((n) => n + 1));
    };
    stopRef.current = stop;
    live.add(stop);
    // Which sections are on screen now: each section's place in the frame, plus where the frame sits and
    // how far the reader has scrolled. Works whether the page scrolls or the frame does. A page that reports
    // none (an app between two screens, or one whose open screen is not marked) has none on screen.
    const compute = () => {
      const frame = ref.current;
      const items = geometry.current;
      if (!frame) return;
      let now: string[] = [];
      if (items.length) {
        const rect = frame.getBoundingClientRect();
        const internal = frame.dataset.scrolls !== undefined ? childScroll.current : 0;
        const top = rect.top + window.scrollY - internal;
        const viewTop = window.scrollY;
        const viewBottom = viewTop + window.innerHeight;
        now = items.filter((s) => top + s.top < viewBottom && top + s.top + s.height > viewTop).map((s) => s.id);
      }
      setVisible((was) => {
        if (was.length === now.length && was.every((id, i) => id === now[i])) return was;
        for (const id of now) if (!was.includes(id)) props.current.onSection?.(id, true);
        for (const id of was) if (!now.includes(id)) props.current.onSection?.(id, false);
        return now;
      });
    };
    window.addEventListener("scroll", compute, { passive: true });
    window.addEventListener("resize", compute, { passive: true });
    const onMessage = (event: MessageEvent) => {
      const frame = ref.current;
      if (stopped || !frame || event.source !== frame.contentWindow || event.origin !== "null") return;
      const m = readFrameMessage(event.data);
      if (!m) return;
      if (m.type === "library:here") {
        // The page it was given is still there: the load that was asked about was the page moving within itself.
        const timer = asked.current.get(m.n);
        if (timer === undefined || !stillThere(m, m.n, key.current)) return;
        clearTimeout(timer);
        asked.current.delete(m.n);
      } else if (m.type === "library:window") {
        // Where the frame stands on the page, read once with the page at rest; the stylesheet gives it the screen under that.
        setWindowed(Math.max(0, Math.round(frame.getBoundingClientRect().top + window.scrollY)));
      } else if (m.type === "library:ready") {
        const fields = props.current.reader;
        if (fields) frame.contentWindow?.postMessage({ type: "library:reader", fields }, "*");
        if (props.current.room) frame.contentWindow?.postMessage({ type: "library:room", room: props.current.room }, "*");
      } else if (m.type === "library:open") {
        if (justPressed()) props.current.onOpen?.(m.item);
      } else if (m.type === "library:ask") {
        const ask = props.current.onAsk;
        const back = (answer: { ok: boolean; note: string }) => !stopped && ref.current?.contentWindow?.postMessage({ type: "library:asked", ok: answer.ok, note: answer.note }, "*");
        if (!ask || asking.current || !justPressed()) return void back({ ok: false, note: "" });
        asking.current = true;
        void ask(m.body)
          .then(back, () => back({ ok: false, note: "" }))
          .finally(() => (asking.current = false));
      } else if (m.type === "library:tone") {
        props.current.onTone?.(m.ground);
      } else if (m.type === "library:active") {
        props.current.onActive?.();
      } else if (m.type === "library:height") {
        const was = grown.current;
        const next = sized(was, m.px, Date.now());
        if (next === was) return;
        grown.current = next;
        // Its content follows its own height: a fixed height from here, scrolling within.
        if (next.scrolls) return void setScrolls(true);
        // The frame's own border is inside its box: the content gets the whole height it reported, with nothing left to scroll.
        setHeight(next.to + Math.max(0, frame.offsetHeight - frame.clientHeight));
        requestAnimationFrame(() => compute());
      } else if (m.type === "library:sections") {
        geometry.current = m.items;
        compute();
      } else if (m.type === "library:scroll") {
        childScroll.current = m.y;
        compute();
      } else if (m.type === "library:link" && openable(m.href)) {
        void confirm({ title: "Open this link?", message: `${m.href} opens in a new tab.`, confirmLabel: "Open link", tone: "primary" }).then((yes) => {
          if (yes) window.open(m.href, "_blank", "noopener,noreferrer");
        });
      }
    };
    window.addEventListener("message", onMessage);
    return () => {
      stopped = true;
      forget();
      live.delete(stop);
      window.removeEventListener("message", onMessage);
      window.removeEventListener("scroll", compute);
      window.removeEventListener("resize", compute);
    };
  }, [state, confirm]);

  const onLoad = () => {
    loads.current += 1;
    if (loads.current < 2 || state.phase !== "shown" || laterLoad(state.mode) === "ignore") return;
    // Asked with a number of its own, and ended if nothing answers it with the frame's key in time.
    const n = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
    asked.current.set(n, setTimeout(() => stopRef.current(), STILL_MS));
    ref.current?.contentWindow?.postMessage({ type: "library:still", n }, "*");
  };

  return (
    <div className="lib-artifact" data-state={state.phase} data-stopped={halted ? "" : undefined} data-visible-sections={visible.join(" ")}>
      {state.phase === "shown" && (
        <iframe
          key={state.token}
          ref={ref}
          className="lib-artifact-frame"
          src={state.src}
          name={key.current}
          title={title}
          sandbox={sandboxAttribute(state.mode)}
          allow={allowAttribute}
          referrerPolicy="no-referrer"
          onLoad={onLoad}
          data-mode={state.mode}
          data-scrolls={scrolls || windowed !== null || state.mode === "static" || height === null ? "" : undefined}
          data-window={windowed !== null ? "" : undefined}
          style={windowed !== null ? ({ "--lib-frame-top": `${windowed}px` } as CSSProperties) : !scrolls && height !== null && state.mode === "scripts" ? { height } : undefined}
        />
      )}
      {state.phase === "loading" && <div className="lib-artifact-wait" aria-busy="true" aria-label="Loading the interactive page" />}
      {state.phase === "failed" && <p className="lib-muted" role="status">{state.message}</p>}
      {state.phase === "stopped" && (
        <p className="lib-banner" role="alert">
          This artifact tried to open something outside its frame, so Vulpes stopped it.{state.kept ? " Whoever looks after this page has been told." : report ? " It is shown again with its scripts off." : ""}
        </p>
      )}
    </div>
  );
}
