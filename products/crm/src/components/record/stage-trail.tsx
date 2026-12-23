import { Badge } from "@/components/ui";
import { barFraction } from "@codefox/shared/charts/geometry";
import { ReaderTimeline } from "@brand/react/ReaderTimeline";
import type { VizFamily } from "@/common/tones";

interface TrailItem {
  key: string;
  label: string;
  /** How long the record sat there: "2d", "9h". */
  dwell: string;
  /** Unrounded, for the rail that makes the stages comparable. */
  dwellMs: number;
  at: Date;
  /** Who moved it, or what did. Null where nobody did (the stage it started at). */
  by: string | null;
  auto: boolean;
  /** The mover is the app itself, drawn as the machine line rather than a face. */
  machine?: boolean;
  /** Said in place of a mover: where the record started, or that older moves are not shown. */
  note?: string;
}

export function StageTrail({ items, autoLabel, family }: { items: TrailItem[]; autoLabel: string; family?: VizFamily }) {
  if (items.length === 0) return null;
  // One scale for the whole trail, measured against the longest stage, and none while the peak is zero: a
  // full bar on a lead created minutes ago names a slowest stage that does not exist yet.
  const peak = Math.max(...items.map((i) => i.dwellMs));
  return (
    <div data-viz={family}>
      <ReaderTimeline
        groupBy="day"
        events={items.map((item, i) => {
          const current = i === items.length - 1;
          return {
            key: item.key,
            at: item.at,
            title: current ? <strong>{item.label}</strong> : item.label,
            by: item.by ?? undefined,
            machine: item.by ? item.machine : undefined,
            children: (
              <>
                <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                  <span>{item.dwell}</span>
                  {item.note ? <span>· {item.note}</span> : null}
                  {/* Named, not just coloured: whether a person or the calendar moved it. */}
                  {item.auto ? <Badge tone="outline">{autoLabel}</Badge> : null}
                </div>
                {peak > 0 ? (
                  // Decoration: the dwell above stays the value a screen reader gets.
                  <div aria-hidden className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.max(barFraction(item.dwellMs, peak) * 100, item.dwellMs > 0 ? 1.5 : 0)}%`,
                        background: current ? "var(--viz-focus)" : "var(--chart-4)",
                      }}
                    />
                  </div>
                ) : null}
              </>
            ),
          };
        })}
      />
    </div>
  );
}
