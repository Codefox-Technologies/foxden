"use client";

import { useRef, useState, type FocusEvent, type PointerEvent, type ReactNode } from "react";
import { cx } from "@/components/ui";

/**
 * The hover layer for Reports' pictures: any mark inside with a `data-tip`
 * shows it in one tooltip, on hover and on keyboard focus alike. The first
 * line is the value and reads strongest; the rest is what it is. The text goes
 * in as text, never as markup (a stage or a company is somebody's typing).
 * Tooltips add to a picture and never gate it: every number is also printed
 * or one click away.
 */
export function ChartTips({ children, className }: { children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ lines: string[]; x: number; y: number } | null>(null);

  const show = (target: EventTarget | null, point?: { x: number; y: number }) => {
    const mark = target instanceof Element ? target.closest<HTMLElement | SVGElement>("[data-tip]") : null;
    const frame = box.current?.getBoundingClientRect();
    if (!mark || !frame || !box.current?.contains(mark)) return setTip(null);
    const r = mark.getBoundingClientRect();
    const x = (point?.x ?? r.left + r.width / 2) - frame.left;
    const y = (point?.y ?? r.top) - frame.top;
    setTip({ lines: (mark.getAttribute("data-tip") ?? "").split("\n"), x, y });
  };

  return (
    <div
      ref={box}
      className={cx("relative", className)}
      onPointerMove={(e: PointerEvent) => show(e.target, { x: e.clientX, y: e.clientY })}
      onPointerLeave={() => setTip(null)}
      onFocus={(e: FocusEvent) => show(e.target)}
      onBlur={() => setTip(null)}
    >
      {children}
      {tip ? (
        <div
          role="tooltip"
          className="pointer-events-none absolute z-20 max-w-64 -translate-x-1/2 -translate-y-[calc(100%+10px)] rounded-lg border border-border bg-popover px-3 py-2 text-xs shadow-md"
          style={{ left: Math.max(60, Math.min(tip.x, (box.current?.clientWidth ?? 0) - 60)), top: tip.y }}
        >
          <p className="font-semibold text-foreground tabular-nums">{tip.lines[0]}</p>
          {tip.lines.slice(1).map((line, i) => (
            <p key={i} className="mt-0.5 text-muted-foreground">{line}</p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
