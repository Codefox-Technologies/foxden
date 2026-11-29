"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { createClassifier, type LineContext, type Reading, type SideState, type Warning } from "./levels";
import type { CallLevels } from "./softphone/index";
import { paintMeter } from "@/packages/brand/react/level-meter";

/** Samples per second: 10 while the console is watched, 2 while the tab is hidden or the display is calm. */
export const FAST_MS = 100;
export const SLOW_MS = 500;
/** A meter falls this much of its length per second (instant attack, soft release, like a hardware meter). */
const RELEASE_PER_S = 2.4;
/** The peak tick holds this long, then falls a segment per sample. */
const PEAK_HOLD_MS = 1000;
/** Both sides unmeasured this long, with the audio running: say so in the slot. */
const UNKNOWN_SAY_MS = 2000;

const CLOSED = new Set(["muted", "held", "reconnecting", "connecting"]);

export type SideView = { state: SideState; silentSeconds: number | null };
export type LevelsView = { caller: SideView; you: SideView; warning: Warning; armed: boolean;
  /** The console's audio needs a click to start (an automatic re-attach). */
  asleep: boolean;
  /** Neither side has been measurable for a while, with the audio running. */
  unmeasured: boolean };

const IDLE: LevelsView = { caller: { state: "connecting", silentSeconds: null }, you: { state: "connecting", silentSeconds: null },
  warning: null, armed: false, asleep: false, unmeasured: false };

/**
 * The meters' clock (EC §3). Pulls `read()` on one interval — 10 Hz, or 2 Hz
 * while the tab is hidden or the display is calm (silence detection carries
 * on; a hidden tab gets no drawing) — classifies each sample, and has a
 * meter's canvas redrawn off the main thread (the brand `level-meter`'s `paintMeter`) only when a
 * whole segment changes: no style invalidation, no layer change, no React
 * render per sample. (A first cut wrote custom properties on a masked track:
 * review 1b measured +55 ms/s at 4× throttle with speech-like levels.)
 * React state changes only when what the words or the slot say changes.
 */
export function useLevels({ read, asleep, line, warnings, calm, meters, onSample }: {
  /** The call's levels now; null when there is no call to read. */
  read: () => CallLevels | null;
  /** The console's audio is suspended (Telnyx's taps live in it). */
  asleep: () => boolean;
  line: Omit<LineContext, "now">;
  warnings?: boolean;
  calm: boolean;
  meters: { caller: RefObject<HTMLElement | null>; you: RefObject<HTMLElement | null> };
  /** Every classified sample, on the meters' clock (the wrap-up replay keeps them: `replay.ts`). */
  onSample?: (now: number, reading: Reading) => void;
}): LevelsView {
  const [view, setView] = useState<LevelsView>(IDLE);
  const latest = useRef({ read, asleep, line, meters, onSample });
  latest.current = { read, asleep, line, meters, onSample };
  const [classifier] = useState(() => createClassifier(warnings));
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    const update = () => setHidden(document.hidden);
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  useEffect(() => {
    const period = hidden || calm ? SLOW_MS : FAST_MS;
    const sides = { caller: { shown: 0, peak: 0, peakAt: 0, lit: -1, drawnPeak: -1 }, you: { shown: 0, peak: 0, peakAt: 0, lit: -1, drawnPeak: -1 } };
    let shownKey = "", last = performance.now(), unknownSince: number | null = null;
    // The lane colours are read again only when the theme changes (an attribute, or the OS scheme).
    const dark = matchMedia("(prefers-color-scheme: dark)");
    const sample = () => {
      const now = performance.now();
      const dt = Math.max(0, now - last) / 1000;
      last = now;
      const { read, asleep, line, meters, onSample } = latest.current;
      const sleeping = asleep();
      const levels = (sleeping ? null : read()) ?? { local: null, remote: null };
      const reading = classifier.read(levels, { ...line, now });
      onSample?.(now, reading);
      unknownSince = levels.local === null && levels.remote === null && !sleeping ? unknownSince ?? now : null;
      for (const key of ["caller", "you"] as const) {
        const el = meters[key].current, s = sides[key], target = reading[key].fill;
        // A closed lane (muted, held, reconnecting, connecting) empties at once: no falling bar, no peak, that looks like sound.
        if (CLOSED.has(reading[key].state)) s.shown = s.peak = 0;
        s.shown = target >= s.shown ? target : Math.max(target, s.shown - RELEASE_PER_S * dt);
        if (s.shown >= s.peak) { s.peak = s.shown; s.peakAt = now; }
        else if (now - s.peakAt > PEAK_HOLD_MS) s.peak = Math.max(s.shown, s.peak - RELEASE_PER_S * dt);
        if (!el || document.hidden) continue;
        // Whole segments only: the CSS draws `--n` of them.
        const n = Number(el.dataset.segments) || 32;
        const lit = s.shown > 0 ? Math.max(1, Math.round(s.shown * n)) : 0, pk = Math.round(s.peak * n);
        // Calm: no peak tick.
        const peak = !calm && pk > lit + 1 ? pk : 0;
        if (lit === s.lit && peak === s.drawnPeak) continue;
        s.lit = lit; s.drawnPeak = peak;
        paintMeter(el.firstElementChild as HTMLCanvasElement, n, lit, peak, (document.documentElement.getAttribute("data-theme") ?? "") + dark.matches);
      }
      const secs = (ms: number | null) => ms === null ? null : Math.floor(ms / 1000);
      const unmeasured = unknownSince !== null && now - unknownSince >= UNKNOWN_SAY_MS;
      const callerSecs = reading.armed && reading.caller.state === "none" ? secs(reading.caller.silentMs) : null;
      const youSecs = reading.armed && reading.you.state === "none" ? secs(reading.you.silentMs) : null;
      // Seconds only matter where they are shown: a side with no sound, on a line whose warnings are armed.
      const key = `${reading.caller.state}|${reading.you.state}|${reading.warning}|${reading.armed}|${sleeping}|${unmeasured}|${callerSecs}|${youSecs}`;
      if (key !== shownKey) {
        shownKey = key;
        setView({ caller: { state: reading.caller.state, silentSeconds: secs(reading.caller.silentMs) }, you: { state: reading.you.state, silentSeconds: secs(reading.you.silentMs) },
          warning: reading.warning, armed: reading.armed, asleep: sleeping, unmeasured });
      }
    };
    sample();
    const timer = setInterval(sample, period);
    return () => clearInterval(timer);
  }, [hidden, calm, classifier]);

  return view;
}
