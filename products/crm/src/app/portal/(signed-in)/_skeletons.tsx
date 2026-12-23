import type { CSSProperties } from "react";
import { Skeleton } from "@brand/react/Skeleton";
import { cx } from "@/components/ui";
import styles from "../portal.module.css";

/*
 * Each piece wears its page's own classes, and a line of text is a bar inside the element the text will be
 * in, so nothing jumps when the numbers land.
 */

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

export function Bar({ width, height = 12 }: { width: number | string; height?: number }) {
  return (
    <Skeleton
      width={width}
      height={height}
      style={{ display: "inline-block", verticalAlign: "middle", maxWidth: "100%" }}
    />
  );
}

/**
 * The bar sits in a span of its own, so a flex row still lays it out on a line of text rather than at the
 * bar's height.
 */
export function Line({ className, width, height }: { className?: string; width: number | string; height?: number }) {
  return (
    <span className={cx("block", className)}>
      <span>
        <Bar width={width} height={height} />
      </span>
    </span>
  );
}

export function StripSkeleton({ cols = 4, hints = {} }: { cols?: number; hints?: Record<number, string | number> }) {
  return (
    <div className={cx("fx-card overflow-hidden", styles.strip)} style={{ "--cols": cols } as CSSProperties}>
      {range(cols).map((i) => {
        const hint = hints[i];
        return (
          <div key={i}>
            <Line className={styles.stripLabel} width={96} height={10} />
            <Line className={styles.stripValue} width={[72, 56, 104, 64][i % 4]!} height={18} />
            {typeof hint === "string" ? <div className={styles.stripHint}>{hint}</div> : null}
            {typeof hint === "number" ? (
              <div className={styles.stripHint}>
                {range(hint).map((j) => (
                  <Line key={j} width={j === hint - 1 ? "60%" : "100%"} height={10} />
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function RowsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <ul className="divide-y divide-border">
      {range(rows).map((i) => (
        <li key={i}>
          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-5 py-3.5 md:grid-cols-[auto_minmax(0,1.2fr)_minmax(0,1fr)_10rem_auto]">
            <Skeleton pill width={32} height={32} className="col-start-1 row-start-1" />
            <span className="col-start-2 row-start-1 min-w-0">
              <Line className="text-sm font-semibold" width={[168, 136, 152][i % 3]!} />
              <Line className="text-xs" width={[104, 120, 88][i % 3]!} height={10} />
            </span>
            <span className="col-span-2 col-start-2 row-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5 md:col-span-1 md:col-start-3 md:row-start-1">
              <Skeleton pill width="100%" height={5} style={{ maxWidth: "9rem" }} />
            </span>
            <span className="hidden md:col-start-4 md:row-start-1 md:block">
              <Line className="text-xs" width={112} height={10} />
              <Line className="text-xs" width={96} height={10} />
            </span>
            <span className="col-start-3 row-start-1 size-4 md:col-start-5" />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function ParagraphSkeleton({ lines = 3, className = "px-5 py-4 text-sm leading-relaxed" }: { lines?: number; className?: string }) {
  return (
    <div className={className}>
      {range(lines).map((i) => (
        <Line key={i} width={i === lines - 1 ? "60%" : "100%"} />
      ))}
    </div>
  );
}

export function BandSkeleton() {
  return <div className={styles.band} aria-hidden />;
}

export function FaceSkeleton() {
  return (
    <div className={styles.face}>
      <Skeleton pill width="4.5rem" height="4.5rem" style={{ boxShadow: "0 0 0 4px var(--fx-surface)" }} />
    </div>
  );
}
