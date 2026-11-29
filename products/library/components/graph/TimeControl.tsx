"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CloseIcon, PauseIcon, PlayIcon } from "@/components/icons";
import { births, timeSpan, type GraphModel } from "./model";

/**
 * The graph's time control (§7.4): pages born per week as a strip of bars, a playhead, and Play, which
 * replays the graph growing from its version history ("watch the company brain form"). The playhead is the
 * canon's "now" marker (§7.7): an ink hairline with the shared ink tag (`fx-now-tag`) under it, the past behind it on
 * the panel. The slider is a real range input, so the keyboard moves it a step at a time; reduced motion replays in a
 * dozen steps rather than as a sweep.
 */
const BARS = 64;
const REPLAY_MS = 12_000;
/** How fast the replay runs: a full pass takes `REPLAY_MS` over the speed. */
const SPEEDS = [1, 2, 4] as const;
const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

const day = (s: number) => new Date(s * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function TimeControl({
  model,
  at,
  onAt,
  playing,
  onPlaying,
  onClose,
  pages,
  links,
}: {
  model: GraphModel;
  at: number | null;
  onAt: (at: number | null) => void;
  playing: boolean;
  onPlaying: (p: boolean) => void;
  /** Leaves the replay for the map. */
  onClose: () => void;
  /** What is in view at the playhead: the screen counts them. */
  pages: number;
  links: number;
}) {
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const span = useMemo(() => timeSpan(model), [model]);
  const bars = useMemo(() => births(model, BARS), [model]);
  const max = Math.max(1, ...bars.pages);
  const now = at ?? span.to;
  const frame = useRef(0);
  const atRef = useRef(now);
  atRef.current = now;

  useEffect(() => {
    if (!playing) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const width = Math.max(1, span.to - span.from);
    // Start over from the beginning when Play is pressed at the end.
    let t = atRef.current >= span.to ? span.from : atRef.current;
    if (still) {
      const step = width / 12;
      const id = setInterval(() => {
        t = Math.min(span.to, t + step);
        onAt(t >= span.to ? null : t);
        if (t >= span.to) onPlaying(false);
      }, 700);
      return () => clearInterval(id);
    }
    let last = performance.now();
    const tick = (ms: number) => {
      t = Math.min(span.to, t + ((ms - last) / (REPLAY_MS / speed)) * width);
      last = ms;
      onAt(t >= span.to ? null : t);
      if (t >= span.to) onPlaying(false);
      else frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame.current);
  }, [playing, span, speed, onAt, onPlaying]);

  const share = (now - span.from) / Math.max(1, span.to - span.from);
  const step = Math.max(1, Math.round((span.to - span.from) / 200));
  return (
    <div className="lib-graph-time" data-graph-reserve data-playing={playing || undefined} role="group" aria-label="Replay">
      <button type="button" className="lib-graph-play" aria-label={playing ? "Pause the replay" : "Replay the graph growing"} aria-pressed={playing} onClick={() => onPlaying(!playing)}>
        {playing ? <PauseIcon size={18} /> : <PlayIcon size={18} />}
      </button>
      <div className="lib-graph-time-read" aria-live="off">
        <b>{at === null ? "Now" : day(now)}</b>
        <span>
          {count(pages, "page", "pages")} · {count(links, "link", "links")}
        </span>
      </div>
      <div className="lib-graph-track">
        <i className="lib-graph-past" aria-hidden style={{ width: `${share * 100}%` }} />
        <div className="lib-graph-bars" aria-hidden>
          {bars.pages.map((v, k) => (
            <i key={k} style={{ height: `${Math.max(6, Math.sqrt(v / max) * 100)}%`, ["--i" as string]: k }} data-past={k / BARS <= share || undefined} data-ai={bars.ai[k]! > 0 || undefined} />
          ))}
        </div>
        <input
          type="range"
          className="lib-graph-range"
          aria-label="The graph as it was on"
          aria-valuetext={at === null ? "Now" : day(now)}
          min={span.from}
          max={span.to}
          step={step}
          value={now}
          onChange={(e) => {
            onPlaying(false);
            const v = Number(e.target.value);
            // A range stops at its last whole step, short of the end unless the span is a whole number
            // of steps, so the last step is now: End reads as now, and Play there starts over.
            onAt(v > span.to - step ? null : v);
          }}
        />
        <div className="lib-graph-axis" aria-hidden>
          <span>{day(span.from)}</span>
          <span>{day(span.to)}</span>
        </div>
      </div>
      <div className="lib-graph-time-end">
        <button type="button" className="lib-graph-speed" aria-label={`Speed ${speed} times, press for ${SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]} times`} onClick={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!)}>
          {speed}×
        </button>
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-icon fx-btn-sm" aria-label="Close the timeline" title="Close (Esc)" onClick={onClose}>
          <CloseIcon size={15} />
        </button>
      </div>
    </div>
  );
}
