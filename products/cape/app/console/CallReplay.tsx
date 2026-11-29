"use client";

import { useEffect, useRef } from "react";
import type { ReplayColumns } from "./replay";
import { REPLAY_STEP_MS } from "./replay";
import styles from "./Softphone.module.css";

/** "0:36", "12:05", "1:02:10". */
export function shortTime(ms: number): string {
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/**
 * The call redrawn in two lanes — the caller in ink above, you in the accent below — with each hold shaded across
 * both lanes and each mute on yours, as the wrap-up's replay and the filed card's small copy (direction A,
 * `console-call-slim.html`). Drawn once on a canvas (again on resize or a theme change), never animated. The colours
 * are the lanes' chassis roles, read from swatches styled in CSS, so the canvas follows the theme.
 */
type Run = { from: number; ms: number };
export default function Replay({ columns, durationMs, labels, label, runs }: {
  /** One column per 3 px of width is ideal; the canvas samples whatever it is given. */
  columns: (width: number) => ReplayColumns;
  durationMs: number;
  /** The "HOLD 0:36" / "MUTED 0:08" flags above the lanes (the wrap-up's large copy). */
  labels: boolean;
  label?: string;
  /** The holds and mutes as measured (ms from the start): drawn and labelled exactly, not at the columns' resolution. */
  runs?: { holds: Run[]; mutes: Run[] };
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const latest = useRef({ columns, runs });
  latest.current = { columns, runs };
  useEffect(() => {
    const el = canvas.current, wrap = box.current;
    if (!el || !wrap) return;
    const draw = () => {
      const width = el.clientWidth, height = el.clientHeight;
      if (!width || !height) return;
      const dpr = window.devicePixelRatio || 1;
      el.width = Math.round(width * dpr); el.height = Math.round(height * dpr);
      const c = el.getContext("2d");
      if (!c) return;
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      c.clearRect(0, 0, width, height);
      const colour = (name: string) => getComputedStyle(wrap.querySelector(`[data-swatch="${name}"]`)!).color;
      const ink = { caller: colour("caller"), you: colour("you"), hold: colour("hold"), mute: colour("mute") };
      const pad = labels ? 14 : 0, top = labels ? 20 : 4, lane = (height - top - 6) / 2;
      const n = Math.max(1, Math.floor((width - pad * 2) / 3));
      const cols = latest.current.columns(n), exact = latest.current.runs;
      const x = (k: number) => pad + k * 3;
      c.font = `600 10.5px ${getComputedStyle(wrap).getPropertyValue("--brand-font-mono") || "monospace"}, monospace`;
      // The holds (both lanes) and the mutes (your lane): a shaded run with a 2 px edge where it began, and its flag.
      const toRuns = (marks: boolean[]) => {
        const out: Run[] = [];
        for (let k = 0; k < marks.length; k++) {
          if (!marks[k]) continue;
          let j = k;
          while (j < marks.length && marks[j]) j++;
          out.push({ from: (k / marks.length) * durationMs, ms: ((j - k) / marks.length) * durationMs });
          k = j;
        }
        return out;
      };
      const span = n * 3, px = (ms: number) => pad + (ms / Math.max(1, durationMs)) * span;
      let flagEnd = -Infinity;
      for (const [list, fill, y0, h, word] of [[exact?.holds ?? toRuns(cols.held), ink.hold, top, lane * 2, "HOLD"],
        [exact?.mutes ?? toRuns(cols.muted), ink.mute, top + lane, lane, "MUTED"]] as const) {
        for (const r of list) {
          const x0 = px(r.from), w = Math.max(2, px(r.from + r.ms) - x0);
          c.globalAlpha = 0.14; c.fillStyle = fill; c.fillRect(x0, y0, w, h);
          c.globalAlpha = 1; c.fillRect(x0, y0, 2, h);
          if (!labels) continue;
          // A flag that would run into the one before it is left out (the key under the replay says it).
          const text = `${word} ${shortTime(r.ms)}`, tw = c.measureText(text).width;
          if (x0 + 1 < flagEnd + 8 || x0 + 1 + tw > width - pad) continue;
          c.fillText(text, x0 + 1, top - 6);
          flagEnd = x0 + 1 + tw;
        }
      }
      c.globalAlpha = 1;
      for (let k = 0; k < n; k++) {
        const hc = Math.max(1, Math.min(1, cols.caller[k] * 1.4) * (lane - 6)), hy = Math.max(1, Math.min(1, cols.you[k] * 1.4) * (lane - 6));
        c.fillStyle = ink.caller; c.fillRect(x(k), top + lane / 2 - hc / 2, 2, hc);
        c.fillStyle = ink.you; c.fillRect(x(k), top + lane + lane / 2 - hy / 2, 2, hy);
      }
    };
    draw();
    const resized = new ResizeObserver(() => draw());
    resized.observe(el);
    const themed = new MutationObserver(draw);
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", draw);
    return () => { resized.disconnect(); themed.disconnect(); scheme.removeEventListener("change", draw); };
  }, [labels, durationMs]);
  return <div ref={box} className={styles.replay} data-labels={labels || undefined}>
    <canvas ref={canvas} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })} data-replay-samples={Math.round(durationMs / REPLAY_STEP_MS)} />
    <span aria-hidden className={styles.swatches}><i data-swatch="caller" /><i data-swatch="you" /><i data-swatch="hold" /><i data-swatch="mute" /></span>
  </div>;
}
