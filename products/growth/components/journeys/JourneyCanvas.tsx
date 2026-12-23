"use client";
import "./journeys.css";

import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { FlowPath, type FlowNode } from "@/packages/brand/react/FlowPath";
import { Button, IconButton } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { FlowDots } from "@/components/moments/FlowDots";

export interface JourneyCanvasProps extends Pick<
  ComponentProps<typeof FlowPath>,
  "label" | "nodes" | "start" | "finish" | "selected" | "onSelect" | "editable" | "onInsert" | "onMove" | "onRemove" | "labels"
> {
  moving?: ReadonlySet<string>;
  feed?: ReactNode;
  note?: ReactNode;
}

const MIN = 0.6;
const MAX = 1.3;

/** The step at `index` of the lane (or the main path). */
function stepBelow(nodes: readonly FlowNode[], laneId: string | null, index: number): string | null {
  if (laneId === null) return nodes[index]?.id ?? null;
  for (const node of nodes) {
    for (const lane of node.lanes ?? []) {
      if (lane.id === laneId) return lane.nodes[index]?.id ?? null;
      const deeper = stepBelow(lane.nodes, laneId, index);
      if (deeper) return deeper;
    }
  }
  return null;
}

export function JourneyCanvas({ moving, feed, note, ...flow }: JourneyCanvasProps) {
  const box = useRef<HTMLDivElement>(null);
  const path = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const touched = useRef(false);
  const [cut, setCut] = useState({ start: false, end: false, below: false });

  // Start where the whole path fits, never larger, and no smaller than 90% (85% on a phone) so its words
  // stay readable; past that it scrolls. Measured again whenever the path's box changes, until the person
  // zooms or pans themselves.
  useLayoutEffect(() => {
    const el = box.current;
    const inner = path.current;
    if (!el || !inner) return;
    const phone = () => window.matchMedia("(max-width: 899px)").matches;
    const place = () => {
      if (touched.current) return;
      // The path's own scroll sizes are its size at 100% (its zoom is outside them), so a second measure
      // agrees.
      if (phone()) {
        const fit = Math.floor((el.clientWidth / Math.max(1, inner.scrollWidth)) * 100) / 100;
        setZoom(fit >= 0.85 ? Math.min(1, fit) : 1);
        const first = el.querySelector<HTMLElement>("[data-flow-id]");
        if (first) {
          const a = first.getBoundingClientRect();
          const b = el.getBoundingClientRect();
          el.scrollLeft = Math.max(0, a.left - b.left + el.scrollLeft + a.width / 2 - el.clientWidth / 2);
        }
        return;
      }
      const fit = Math.floor((el.clientHeight / Math.max(1, inner.scrollHeight)) * 100) / 100;
      setZoom(Math.max(0.9, Math.min(1, fit)));
    };
    place();
    const seen = new ResizeObserver(() => place());
    seen.observe(inner);
    // A finger or a wheel on the canvas is the person's own pan: from then on it stays where they put it.
    const own = () => {
      touched.current = true;
    };
    el.addEventListener("pointerdown", own);
    el.addEventListener("wheel", own, { passive: true });
    return () => {
      seen.disconnect();
      el.removeEventListener("pointerdown", own);
      el.removeEventListener("wheel", own);
    };
  }, [flow.nodes]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const update = () => setCut({ start: el.scrollLeft > 1, end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1, below: el.scrollTop + el.clientHeight < el.scrollHeight - 1 });
    update();
    el.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => {
      el.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
    };
  }, [zoom, flow.nodes]);

  const step = (by: number) => {
    touched.current = true;
    setZoom((z) => Math.max(MIN, Math.min(MAX, Math.round((z + by) * 10) / 10)));
  };

  return (
    <div className="growth-canvas">
      <div className="growth-canvas-scroll" ref={box} data-cut-start={cut.start || undefined} data-cut-end={cut.end || undefined}>
        <div className="growth-canvas-path" ref={path} style={{ zoom }}>
          <FlowPath
            {...flow}
            look="canvas"
            link={({ laneId, index }) => {
              const to = stepBelow(flow.nodes, laneId, index);
              // Neighbouring arrows set off at different moments, worked out from where the arrow is so a second draw
              // agrees.
              return to && moving?.has(to) ? <FlowDots length={30} delay={((index + (laneId?.endsWith(":no") ? 2 : laneId ? 1 : 0)) % 4) * 0.55} /> : null;
            }}
          />
        </div>
      </div>
      {feed}
      {cut.below ? (
        <Button
          size="sm"
          variant="secondary"
          className="growth-canvas-more"
          leading={<Icon name="arrow-down" />}
          onClick={() => {
            touched.current = true;
            const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            box.current?.scrollBy({ top: Math.round((box.current.clientHeight * 2) / 3), behavior: still ? "auto" : "smooth" });
          }}
        >
          More of the path below
        </Button>
      ) : null}
      <div className="growth-canvas-zoom" role="group" aria-label="Zoom">
        <IconButton aria-label="Zoom out" variant="ghost" disabled={zoom <= MIN} onClick={() => step(-0.1)}>
          <Icon name="minus" />
        </IconButton>
        <span aria-live="polite">{Math.round(zoom * 100)}%</span>
        <IconButton aria-label="Zoom in" variant="ghost" disabled={zoom >= MAX} onClick={() => step(0.1)}>
          <Icon name="plus" />
        </IconButton>
      </div>
      {note ? <p className="growth-canvas-note">{note}</p> : null}
    </div>
  );
}
