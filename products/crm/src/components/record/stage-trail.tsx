import { Badge, cx } from "@/components/ui";
import { barFraction } from "@codefox/shared/charts/geometry";
import type { VizFamily } from "@/common/tones";

interface TrailItem {
  key: string;
  /** The stage's name, as this instance calls it. */
  label: string;
  /** How long the record sat there: "2d", "9h". */
  dwell: string;
  /** The same dwell, unrounded, for the rail that makes the stages comparable. */
  dwellMs: number;
  /** When it entered the stage. */
  when: string;
  /** Who moved it, or what did. Null where nobody did — the stage it started at. */
  by: string | null;
  /** Moved by the calendar or Arctic rather than by a person. */
  auto: boolean;
}

/**
 * Where the record has been and how long each stage held it: the History
 * dialog of both the lead and the opportunity journey.
 *
 * The page used to say only what set the CURRENT stage, in one line — which
 * answers "who moved it" and leaves out the question a rep actually opens a
 * lead with, "has this been sitting". The dwell beside each stage is the whole
 * point: three days in Contacted reads differently from thirty, and neither
 * reads at all as a date.
 */
/** `family`: whose stages these are (a lead's on a lead page); the current one wears that hue, the pipeline's by default. */
export function StageTrail({ items, autoLabel, family }: { items: TrailItem[]; autoLabel: string; family?: VizFamily }) {
  if (items.length === 0) return null;
  // The dwell is the point of this card and a column of "2d"/"30d" is compared
  // by reading, not by looking — so each row carries a rail measured against the
  // longest stage. One scale for the whole trail, and none at all while the peak
  // is zero: a full bar on a lead created minutes ago names a slowest stage that
  // does not exist yet.
  const peak = Math.max(...items.map((i) => i.dwellMs));
  return (
    <ol data-viz={family} className="relative space-y-3 before:absolute before:top-2 before:bottom-2 before:left-[5px] before:w-px before:bg-border">
      {items.map((item, i) => {
        const current = i === items.length - 1;
        return (
          <li key={item.key} className="relative pl-6">
            <span
              aria-hidden
              className={cx(
                "absolute top-1.5 left-0 size-[11px] rounded-full ring-2 ring-card",
                current ? "bg-[var(--viz-focus)]" : "bg-muted-foreground/40",
              )}
            />
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span
                className={cx(
                  "text-sm",
                  current ? "font-semibold text-foreground" : "font-medium text-foreground/80",
                )}
              >
                {item.label}
              </span>
              <span className="text-xs tabular-nums text-muted-foreground">{item.dwell}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground/80">
              <span>{item.when}</span>
              {item.by ? <span>· {item.by}</span> : null}
              {/* Named, not just coloured: whether a person or the calendar moved
                  the lead is the difference between a stage a rep can defend and
                  one they cannot. */}
              {item.auto ? <Badge tone="outline">{autoLabel}</Badge> : null}
            </div>
            {peak > 0 ? (
              // Decoration: the dwell above stays the value a screen reader gets.
              <div aria-hidden className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full"
                  style={{
                    // A stage with a real but tiny dwell keeps a visible sliver —
                    // at 0.2% of the peak it rounds to nothing and reads as zero.
                    width: `${Math.max(barFraction(item.dwellMs, peak) * 100, item.dwellMs > 0 ? 1.5 : 0)}%`,
                    background: current ? "var(--viz-focus)" : "var(--chart-4)",
                  }}
                />
              </div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
