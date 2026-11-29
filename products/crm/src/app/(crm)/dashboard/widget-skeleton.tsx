import { Skeleton } from "@brand/react/Skeleton";
import { FluidChartSkeleton } from "@brand/react/FluidCharts";

/**
 * What a widget looks like while it is still being counted: on the page, and
 * for a card drawn alone in edit mode. Its card and head as the body will draw
 * them (a single number's card, else a panel's ruled head over its chart), so
 * the card keeps its size when the numbers land (the skeleton rule; a
 * bare chart shape was half the card's height, Corwin).
 */
export function skeletonFor(widget: { kind: string; config?: unknown }) {
  const viz = widget.kind === "report" ? (widget.config as { viz?: string } | undefined)?.viz : undefined;
  if (viz === "number") {
    // Metric's own spacing: its label, the figure, the line under it, then the clock.
    return (
      <div aria-hidden className="fx-card overflow-hidden border-t-2 border-t-[var(--viz-focus)] p-4">
        <Skeleton width={120} height={24} />
        <div className="mt-3"><Skeleton width={72} height={32} /></div>
        <div className="mt-1.5"><Skeleton width={150} height={20} /></div>
        <div className="mt-3"><Skeleton width={112} height={23} pill /></div>
      </div>
    );
  }
  const chart =
    widget.kind !== "report" ? (
      <FluidChartSkeleton form="bars" rows={3} />
    ) : viz === "list" ? (
      <FluidChartSkeleton form="bars" rows={5} />
    ) : (
      <FluidChartSkeleton form={viz === "line" ? "trend" : viz === "column" ? "columns" : viz === "funnel" ? "funnel" : viz === "pie" ? "gauge" : "bars"} />
    );
  return (
    <div aria-hidden className="fx-card overflow-hidden">
      <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-4">
        {/* The head's line: its icon and name. */}
        <div className="flex h-[27px] items-center">
          <Skeleton width={136} height={18} />
        </div>
        <Skeleton width={112} height={22} pill />
      </div>
      <div className="px-5 py-5">{chart}</div>
    </div>
  );
}
