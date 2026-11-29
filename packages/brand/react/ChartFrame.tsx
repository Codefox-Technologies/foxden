"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { cx } from "./cx";
import { textOn } from "./chart-geometry";

/** Measure the frame, never the plot. The server and hydration use defaultWidth.
 * Four pixels on each side keep the focus ring inside the scroll frame.
 * height reserves the plot's space; legends and the table may grow below it.
 * Use this render prop from a client component, or pass explicit chart sizes
 * from a server component. No chart geometry needs browser APIs.
 */
export interface ChartFrameProps extends Omit<ComponentProps<"div">, "children"> {
  /** Minimum reserved plot height in CSS pixels; legends and tables may extend it. */
  height: number;
  /** Width supplied before measuring, in CSS pixels; defaults to 600. */
  defaultWidth?: number;
  /** Render function receiving the measured usable width in CSS pixels. */
  children: (width: number) => ReactNode;
}
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Measures a chart container and supplies usable CSS pixel width to its render function. */
export function ChartFrame({ height, defaultWidth = 600, children, className, style, ref, ...props }: ChartFrameProps) {
  const node = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(defaultWidth);
  // Measure before the first paint (a layout effect), so a chart never shows its default width and then jumps:
  // the jump read as truncated labels and squeezed plots for a moment after load. The observer follows resizes.
  useIsomorphicLayoutEffect(() => {
    const element = node.current;
    if (!element) return;
    const measure = (raw: number) => {
      const next = Math.floor(raw) - 8;
      if (next > 0) setWidth(current => current === next ? current : next);
    };
    measure(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(entries => measure(entries[0]?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <div {...props} ref={element => {
    node.current = element;
    if (typeof ref === "function") return ref(element);
    if (ref) ref.current = element;
  }} className={cx("fx-chart-frame", className)} style={{ minHeight: height, ...style }}>{children(width)}</div>;
}

/** Canonical ramps share a tested server fallback (three light, two dark).
 * Recheck computed fills for today's chassis and local theme overrides.
 * Observe ancestors only, so our own text attributes cannot cause a loop.
 */
export function HeatSurface({ children, ...props }: ComponentProps<"div">) {
  const node = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = node.current;
    if (!element) return;
    const update = () => {
      const ink = getComputedStyle(element).color;
      for (const cell of element.querySelectorAll<SVGGElement>('[data-heat-cell]')) {
        const rect = cell.querySelector('rect'), text = cell.querySelector('text');
        if (rect && text) text.dataset.text = textOn(getComputedStyle(rect).fill, ink);
      }
    };
    update();
    const observer = new MutationObserver(update);
    for (let parent: Element | null = element.parentElement; parent; parent = parent.parentElement) observer.observe(parent, { attributes: true });
    document.fonts?.ready.then(update);
    return () => observer.disconnect();
  }, [children]);
  return <div {...props} ref={node}>{children}</div>;
}
