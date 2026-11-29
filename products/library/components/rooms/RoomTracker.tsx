"use client";

import { useEffect } from "react";
import { safeLocal } from "@/packages/brand/react/storage";
import { BEAT_MS, HOME_KEY, IDLE_MS, RESUME_MS } from "@/lib/rooms/visits/track";
import { ROOM_ACTIVE, ROOM_PDF_PAGE, ROOM_SECTION, type RoomActiveDetail, type RoomPdfPageDetail, type RoomSectionDetail } from "./events";

/**
 * The visit tracker (design §11.5), the old data room's `room.js` ported: reading time on
 * the item, on each section of a doc, each page of a PDF (`library:room-pdf-page`, from RoomPdf) and each
 * section of an artifact (`library:room-section`, from RoomArtifact), and how far down it was read. Input inside
 * a frame (a custom room's page, an artifact) is heard as `library:room-active`.
 *
 * - **Nothing is tracked until a real input** (a scroll, a wheel, a pointer, a key, a touch), and never
 *   under automation (`navigator.webdriver`), so a link scanner, a chat app's preview or a detonation
 *   sandbox that loads the page and waits is not a visit. Fetching a page records nothing.
 * - **Time counts** only while the tab is visible and focused and the reader did something in the last
 *   45 s, and goes to the part across the reading line, a third of the way down the screen.
 * - **A heartbeat every 15 s** carries the seconds (one clock counts them and sends the beat, so each second lands in its own beat); a beacon carries the rest, marked final, when the
 *   page goes away (or the reader moves to another item of the room), so the visit can end in two minutes
 *   rather than ten. Every tab of one person is one visit: its id lives in this browser's storage.
 *
 * Draws nothing. The question form (./AskForm.tsx) reads the visit and the part most read from here.
 */

export interface TrackedSection {
  id: string;
  /** Where it starts among the doc's drawn blocks; -1 for the introduction. */
  at: number;
}

const storageKey = (token: string) => `library:visit:${token}`;

/** Visitors who have shown a real input in this tab: moving on to another item of the room is no scanner. */
const begun = new Set<string>();

/** Where the reader has been looking, one entry a second, for a question's part. */
const dwell: Array<[number, string]> = [];

/** The visit any tab of this person last used, if it is recent. */
export function storedVisit(token: string): string | null {
  try {
    const v = JSON.parse(safeLocal.get(storageKey(token)) ?? "null") as { sid?: unknown; at?: unknown } | null;
    return v && typeof v.sid === "string" && typeof v.at === "number" && Date.now() - v.at < RESUME_MS ? v.sid : null;
  } catch {
    return null;
  }
}

function keepVisit(token: string, sid: string): void {
  safeLocal.set(storageKey(token), JSON.stringify({ sid, at: Date.now() }));
}

/** The part read longest in the minute before (a question's form takes it when first opened). */
export function readMost(): string {
  const since = Date.now() - 60_000;
  const n = new Map<string, number>();
  for (const [t, id] of dwell) if (t >= since) n.set(id, (n.get(id) ?? 0) + 1);
  let best = "";
  let most = 0;
  for (const [id, c] of n) if (c > most) [best, most] = [id, c];
  return best;
}

/** A call to the room's API; a visit id it answers with is kept for every tab. */
export async function roomApi(token: string, path: "open" | "beat" | "ask", payload: Record<string, unknown>, keepalive = false): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`/r/${token}/api/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), keepalive });
    const json = (res.ok ? await res.json() : null) as Record<string, unknown> | null;
    if (json && typeof json.sid === "string") keepVisit(token, json.sid);
    return json;
  } catch {
    return null;
  }
}

export function RoomTracker({ token, item, sections }: { token: string; item: string | null; sections?: TrackedSection[] }) {
  const key = item ?? HOME_KEY;
  const sectionKey = JSON.stringify(sections ?? null);
  useEffect(() => {
    const docSections: TrackedSection[] | null = JSON.parse(sectionKey);
    const automated = navigator.webdriver === true;
    let sid = storedVisit(token);
    let started = false;
    let lastActive = 0;
    const currentSid = () => storedVisit(token) ?? sid;
    const post = (path: "open" | "beat", payload: Record<string, unknown>, keepalive = false) =>
      roomApi(token, path, payload, keepalive).then((j) => {
        if (j && typeof j.sid === "string") sid = j.sid;
        return j;
      });

    // ------------------------------------------------------------- activity
    // The open: made on the first real input, so a page that is fetched and left is no visit.
    const start = () => {
      if (started || automated) return;
      started = true;
      begun.add(token);
      void post("open", { sid: currentSid(), item: key });
    };
    let savedAt = 0;
    const touch = (e?: Event) => {
      if (e && e.isTrusted === false) return; // a script's synthetic event is not a reader
      lastActive = Date.now();
      start();
      const s = currentSid();
      if (s && Date.now() - savedAt > 5000) {
        savedAt = Date.now();
        keepVisit(token, s);
      }
    };
    const inputs = ["scroll", "pointerdown", "keydown", "touchstart", "wheel"] as const;
    for (const ev of inputs) addEventListener(ev, touch, { passive: true });
    let lastMove = 0;
    const move = (e: PointerEvent) => {
      const t = Date.now();
      if (t - lastMove > 1000) {
        lastMove = t;
        touch(e);
      }
    };
    addEventListener("pointermove", move, { passive: true });
    // Input inside an item's frame never reaches this window: a custom room's page fills it, so its reader's every
    // press, key and wheel lands in the frame. The frame's runtime reports them (only the browser's own events, at
    // most one a second; ArtifactFrame's `onActive`), and they count here as the same input would on the page.
    const inFrame = (e: Event) => {
      if ((e as CustomEvent<RoomActiveDetail>).detail.item === key) touch();
    };
    addEventListener(ROOM_ACTIVE, inFrame);
    // Someone who already read another item of this room in this tab is reading this one too.
    if (begun.has(token) && !automated) {
      lastActive = Date.now();
      start();
    }
    const looking = () => document.visibilityState === "visible" && document.hasFocus();

    // ---------------------------------------------------------------- parts
    const line = () => innerHeight / 3;
    const pdfPages = new Set<number>();
    const artifactSections = new Set<string>();
    const onPdf = (e: Event) => {
      const d = (e as CustomEvent<RoomPdfPageDetail>).detail;
      if (d.item !== key) return;
      if (d.visible) pdfPages.add(d.page);
      else pdfPages.delete(d.page);
    };
    const onSection = (e: Event) => {
      const d = (e as CustomEvent<RoomSectionDetail>).detail;
      if (d.item !== key) return;
      if (d.visible) artifactSections.add(d.section);
      else artifactSections.delete(d.section);
      // A frame that scrolls itself moves its sections; the reader moved it.
      if (started) lastActive = Date.now();
    };
    addEventListener(ROOM_PDF_PAGE, onPdf);
    addEventListener(ROOM_SECTION, onSection);

    /** The part across the reading line now, or null for an item with none. */
    const current = (): string | null => {
      if (docSections?.length) {
        const blocks = document.querySelector(".lib-delivered")?.children;
        let at = docSections[0]!;
        for (const s of docSections) {
          if (s.at < 0) continue;
          const el = blocks?.[s.at];
          if (el && el.getBoundingClientRect().top <= line()) at = s;
          else if (el) break;
        }
        return at.id;
      }
      if (pdfPages.size) {
        const shown = [...pdfPages].sort((a, b) => a - b);
        for (const n of shown) {
          const r = document.querySelector(`[data-room-pdf="${CSS.escape(key)}"] [data-pdf-page="${n}"]`)?.getBoundingClientRect();
          if (r && r.top <= line() && r.bottom > line()) return String(n);
        }
        return String(shown[0]);
      }
      if (artifactSections.size) {
        const order = (document.querySelector(".lib-artifact") as HTMLElement | null)?.dataset.visibleSections?.split(" ") ?? [];
        return order.find((id) => artifactSections.has(id)) ?? [...artifactSections][0]!;
      }
      return null;
    };

    // ---------------------------------------------------------------- depth
    let depth = 0;
    const measure = () => {
      const article = document.querySelector("article") ?? document.querySelector("main");
      if (!article) return;
      const r = article.getBoundingClientRect();
      depth = Math.max(depth, Math.min(1, Math.max(0, (innerHeight - r.top) / Math.max(1, r.height))));
    };
    addEventListener("scroll", measure, { passive: true });
    addEventListener("resize", measure, { passive: true });
    measure();

    // ---------------------------------------------------------------- clock
    let pending = 0;
    const pendingParts = new Map<string, number>();
    let sentDepth = 0;
    let last = performance.now();
    let sinceBeat = 0;
    // One clock: each second counts, then every BEAT_MS the beat goes, so a second always lands in the beat
    // it belongs to (two timers due at once would leave that to the browser's order).
    const tick = setInterval(() => {
      const t = performance.now();
      const dt = Math.min(2, (t - last) / 1000);
      last = t;
      count(dt);
      if ((sinceBeat += 1000) >= BEAT_MS) beat();
    }, 1000);
    function count(dt: number) {
      if (!started || !looking()) return;
      const part = current();
      if (part) {
        dwell.push([Date.now(), part]);
        if (dwell.length > 120) dwell.shift();
      }
      if (Date.now() - lastActive > IDLE_MS) return;
      pending += dt;
      if (part) pendingParts.set(part, (pendingParts.get(part) ?? 0) + dt);
    }

    const payload = (final: boolean) => ({
      sid: currentSid(),
      item: key,
      active: Math.round(pending * 10) / 10,
      sections: Object.fromEntries([...pendingParts].map(([k, v]) => [k, Math.round(v * 10) / 10])),
      depth: Math.round(depth * 1000) / 1000,
      final,
    });
    const clear = () => {
      pending = 0;
      pendingParts.clear();
      sentDepth = depth;
    };
    function beat() {
      sinceBeat = 0;
      if (!started || (pending < 1 && depth <= sentDepth + 0.01)) return;
      const p = payload(false);
      clear();
      void post("beat", p, true);
    }
    // Leaving (or hiding the tab): the rest of the time, marked final, so the visit can end in two minutes
    // rather than ten. Sent even with nothing pending; a page that never started a visit sends nothing.
    const flush = () => {
      if (!started) return;
      const p = payload(true);
      clear();
      const blob = new Blob([JSON.stringify(p)], { type: "text/plain" });
      if (!(navigator.sendBeacon && navigator.sendBeacon(`/r/${token}/api/beat`, blob))) void post("beat", p, true);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
      else if (started) lastActive = Date.now(); // back on the tab: reading again, but never the first input
    };
    // Another window or tab taking focus: this one's seconds go now, before the next tab's, which the wall clamp needs.
    addEventListener("blur", beat);
    addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      // Moving to another item of the room (the app navigates without unloading): this item's rest, as on leaving.
      flush();
      clearInterval(tick);
      for (const ev of inputs) removeEventListener(ev, touch);
      removeEventListener("pointermove", move);
      removeEventListener(ROOM_ACTIVE, inFrame);
      removeEventListener(ROOM_PDF_PAGE, onPdf);
      removeEventListener(ROOM_SECTION, onSection);
      removeEventListener("scroll", measure);
      removeEventListener("resize", measure);
      removeEventListener("blur", beat);
      removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [token, key, sectionKey]);
  return null;
}
