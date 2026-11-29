"use client";

import { useId, useState, type ComponentProps } from "react";
import { cx } from "./cx";
import { useLocale } from "./locale";
import { rove } from "./overlay";
import { nearestPoint, type ChartTipPoint } from "./chart-geometry";

/** One keyboard stop over a server-rendered chart. Arrows inspect readings;
 * Escape dismisses the readout. Data remains in the chart's table without JS.
 * Rectangular and path targets are larger than their marks. Line plots snap
 * across the whole plot and report every series at the same time position.
 */
export interface ChartTipProps extends Omit<ComponentProps<"div">, "children" | "defaultValue" | "onChange"> {
  /** Accessible chart name, followed by keyboard inspection instructions (LocaleProvider's messages.charts.tipInstructions). */
  label: string;
  /** Readings and hit targets in keyboard navigation order. */
  points: readonly ChartTipPoint[];
  /** Targets individual marks or snaps across the plot; defaults to "marks". */
  mode?: "marks" | "crosshair";
  /** Top and bottom crosshair insets in CSS pixels. */
  plotBounds?: {
  /** Inset from the plot top in CSS pixels. */
  top: number;
  /** Inset from the plot bottom in CSS pixels. */
  bottom: number;
};
  /** SVG target width and height in CSS pixels; defaults to [600, 280]. */
  viewBox?: readonly [number, number];
  /** Controlled index into points; null hides the readout. */
  value?: number | null;
  /** Initial point index; defaults to null. */
  defaultValue?: number | null;
  /** Called with the active point index, or null when dismissed. */
  onValueChange?: (index: number | null) => void;
}

/** Adds keyboard and pointer inspection to chart readings without hiding the data-table fallback. */
export function ChartTip({ label, points, mode = "marks", viewBox = [600, 280], plotBounds, value, defaultValue = null, onValueChange, className, onKeyDown, onFocus, onBlur, onPointerMove, onPointerLeave, ...props }: ChartTipProps) {
  const [own, setOwn] = useState<number | null>(defaultValue);
  const id = useId();
  const m = useLocale().messages.charts;
  const active = value === undefined ? own : value;
  const point = active == null ? undefined : points[active];
  const change = (next: number | null) => { if (value === undefined) setOwn(next); if (next !== active) onValueChange?.(next); };
  if (!points.length) return null;
  const [width, height] = viewBox;
  return <div {...props} className={cx("fx-chart-tip-layer", className)} role="group" tabIndex={0}
    aria-label={m.tipInstructions(label)}
    aria-describedby={point ? id : undefined}
    onFocus={event => { onFocus?.(event); if (!event.defaultPrevented && active == null) change(0); }}
    onBlur={event => { onBlur?.(event); if (!event.currentTarget.contains(event.relatedTarget)) change(null); }}
    onKeyDown={event => {
      onKeyDown?.(event);
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "Escape") { event.preventDefault(); change(null); return; }
      const key = event.key === "ArrowRight" ? "ArrowDown" : event.key === "ArrowLeft" ? "ArrowUp" : event.key;
      const next = rove(key, points.length, active ?? -1, false);
      if (next != null) { event.preventDefault(); change(next); }
    }}
    onPointerMove={event => {
      onPointerMove?.(event);
      if (event.defaultPrevented || mode !== "crosshair") return;
      const box = event.currentTarget.getBoundingClientRect();
      change(nearestPoint(points.map(p => p.x), (event.clientX - box.left) / box.width * 100));
    }}
    onPointerLeave={event => { onPointerLeave?.(event); if (!event.defaultPrevented && !event.currentTarget.matches(":focus")) change(null); }}>
    {mode === "crosshair" ? <div className="fx-chart-hit-box fx-chart-hit-crosshair" /> : points.map((p, i) => p.path
      ? <svg key={i} className="fx-chart-hit-layer" width={width} height={height} aria-hidden="true"><path d={p.path} className="fx-chart-hit fx-chart-hit-path" data-active={active === i || undefined} onPointerMove={() => change(i)} /></svg>
      : <span key={i} aria-hidden="true" className="fx-chart-hit-box" data-active={active === i || undefined} onPointerMove={() => change(i)} style={{ left: `${p.hit ? p.hit.x + p.hit.width / 2 : p.x}%`, top: `${p.hit ? p.hit.y + p.hit.height / 2 : p.y}%`, width: `${p.hit?.width ?? 0}%`, height: `${p.hit?.height ?? 0}%` }} />)}
    {point && <>
      {mode === "crosshair" && <span className="fx-chart-crosshair" style={{ left: `${point.x}%`, ...plotBounds }} aria-hidden="true" />}
      <div id={id} className="fx-chart-tip" role="status" aria-live="polite" aria-atomic="true" style={point.x > 50 ? { right: "2%" } : { left: "2%" }} data-side={point.x > 50 ? "left" : "right"}>
        <span className="fx-chart-tip-title">{point.label}</span>
        {point.values.map((row, i) => <span className="fx-chart-tip-row" key={i}><strong>{row.value}</strong><span>{row.label}</span></span>)}
      </div>
    </>}
  </div>;
}
