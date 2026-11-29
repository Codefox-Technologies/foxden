"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AxisView, type TimeAxisProps } from "./Now";
import { axisFraction, labelFlips, settleLabels, type SettledLabel } from "./time-axis";

const useAxisLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;
/** The flex gap between a label's name and its note (`.fx-axis-label`). */
const LABEL_GAP = 5;
/** The least of a name kept when a label must be cut: three or four letters and the ellipsis. */
const NAME_MIN = 32;

/**
 * The time axis with measured, collision-free labels (`TimeAxis settle`). The only part of the axis that needs the
 * browser: it measures each lane's labels after layout (and again once fonts load and on resize), settles them beside
 * their marks, clear of the now line and of each other (`settleLabels`), and draws the same AxisView with those places.
 */
export function SettledTimeAxis({ ref, ...props }: TimeAxisProps) {
  const { span, lanes, now, settle: shouldSettle = true } = props;
  const frame = useRef<HTMLDivElement>(null);
  const [settled, setSettled] = useState<Array<{ width: number; labels: SettledLabel[] }>>([]);
  useAxisLayoutEffect(() => {
    const root = frame.current;
    if (!shouldSettle || !root) return;
    const measure = () => {
      const next = Array.from(root.querySelectorAll<HTMLElement>(".fx-axis-track")).map((track, index) => {
        const width = track.getBoundingClientRect().width;
        const labels = Array.from(track.querySelectorAll<HTMLElement>(".fx-axis-label")).map((label, i) => {
          const mark = lanes[index]!.marks[i]!;
          // scrollWidth is the text's own width even while a cut label clips it.
          const name = (label.querySelector("b")?.scrollWidth ?? 0) + 1;
          const note = label.querySelector("small");
          const noteWidth = note ? note.scrollWidth + 1 : 0;
          return {
            x: axisFraction(span, mark.at) * width,
            width: name + (note ? LABEL_GAP + noteWidth : 0) + 1,
            stackWidth: note ? Math.max(name, noteWidth) + 1 : undefined,
            minWidth: note ? noteWidth + LABEL_GAP + Math.min(name, NAME_MIN) + 1 : Math.min(name, NAME_MIN),
            pad: (mark.size ?? 10) / 2 + 6,
            flip: labelFlips(span, mark.at, now),
          };
        });
        const nowAt = now >= span.start && now <= span.end ? axisFraction(span, now) * width : undefined;
        return { width, labels: settleLabels(labels, width, { now: nowAt }) };
      });
      setSettled(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(root);
    let active = true;
    document.fonts?.ready.then(() => { if (active) measure(); });
    return () => { active = false; observer?.disconnect(); };
  }, [shouldSettle, lanes, now, span.start, span.end]);
  return (
    <AxisView
      {...props}
      settled={settled}
      ref={(element: HTMLDivElement | null) => {
        frame.current = element;
        if (typeof ref === "function") return ref(element);
        if (ref) ref.current = element;
      }}
    />
  );
}
