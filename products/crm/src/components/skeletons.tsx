import type { ReactNode } from "react";
import { Skeleton } from "@brand/react/Skeleton";
import { HeadBand, type HeadBandProps } from "@brand/react/Frame";
import { SkeletonWords } from "./skeleton-words";

/**
 * Not the suite's `SkeletonFilterBar`, whose card frame Fennec's bar does not have, so every list under it
 * would settle too high.
 */
export function ListFilterBarSkeleton({
  search = true,
  controls = [96],
  className = "mb-4",
}: {
  search?: boolean;
  controls?: readonly number[];
  /** `""` inside a `space-y-*` stack. */
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      {search ? (
        <Skeleton height={36} width="auto" className="min-w-0 flex-1 max-sm:basis-full sm:min-w-[15rem]" />
      ) : null}
      {controls.map((width, i) => (
        <Skeleton key={i} width={width} height={36} />
      ))}
    </div>
  );
}

/** At the real one's line heights, so the first card does not move when the screen lands. */
export function SettingsHeaderSkeleton({
  titleWidth = 192,
  words,
  actions = [],
}: {
  titleWidth?: number;
  words?: { title: string; description: string };
  actions?: readonly { width: number; sm?: boolean }[];
}) {
  return (
    <div className="mb-4 flex min-h-[var(--fx-control-h)] flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-1 basis-80 flex-wrap items-center gap-x-3 gap-y-0.5">
        {words ? (
          <>
            <div className="flex items-center gap-2">
              <Skeleton width={18} height={18} style={{ flex: "none" }} />
              <div className="text-lg font-semibold tracking-tight text-balance">
                <SkeletonWords>{words.title}</SkeletonWords>
              </div>
            </div>
            <p className="max-w-3xl text-xs">
              <SkeletonWords>{words.description}</SkeletonWords>
            </p>
          </>
        ) : (
          <>
            <div className="flex h-[30px] items-center gap-2">
              <Skeleton width={18} height={18} />
              <Skeleton width={titleWidth} height={18} />
            </div>
            <div className="flex h-5 min-w-0 items-center">
              <Skeleton width={320} height={12} style={{ maxWidth: "100%" }} />
            </div>
          </>
        )}
      </div>
      {actions.length ? (
        <div className="flex flex-wrap items-center gap-2">
          {actions.map(({ width, sm }, i) => (
            <Skeleton key={i} width={width} height={sm ? "var(--fx-control-h-sm)" : "var(--fx-control-h)"} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function SettingsSectionSkeleton({
  lines = 3,
  action,
  children,
}: {
  lines?: number;
  action?: number;
  children?: ReactNode;
}) {
  return (
    <div className="fx-card overflow-hidden">
      <div className="flex items-center justify-between gap-x-4 border-b border-border px-5 py-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex h-[27px] items-center">
            <Skeleton width={160} height={16} />
          </div>
          <div className="mt-0.5 flex h-5 items-center">
            <Skeleton width={288} height={12} style={{ maxWidth: "100%" }} />
          </div>
        </div>
        {action ? <Skeleton width={action} height={20} pill style={{ flex: "none" }} /> : null}
      </div>
      {children ?? (
        <div className="fx-skel-stack p-5">
          {Array.from({ length: lines }, (_, i) => (
            <Skeleton key={i} height={14} width={i === lines - 1 && lines > 1 ? "60%" : "100%"} />
          ))}
        </div>
      )}
    </div>
  );
}

export function StatCardSkeleton({
  label = 88,
  value = 64,
  hint,
}: {
  label?: number;
  value?: number;
  hint?: number;
}) {
  return (
    <div className="fx-card p-4">
      <div className="flex h-5 items-center">
        <Skeleton width={label} height={12} />
      </div>
      <Skeleton width={value} height={24} style={{ marginTop: 6 }} />
      {hint ? <Skeleton width={hint} height={12} style={{ marginTop: 4 }} /> : null}
    </div>
  );
}


/** A bar that sits on a line of text, so the line box (not the bar) sets the height. */
const ON_LINE = { display: "inline-block", verticalAlign: "middle", maxWidth: "100%" } as const;

export function PageHeadSkeleton({
  title = 176,
  description = 280,
  below,
  actions = [],
  composition,
}: {
  title?: number;
  description?: number;
  below?: number;
  /**
   * Each control on the right, as a width (a button, the control height) or a width and height (a 38px
   * filter menu, a 40px segmented control).
   */
  actions?: Array<number | readonly [number, number | string]>;
  composition?: HeadBandProps["composition"];
}) {
  const head = (
    <div className="fx-page-head">
      <div className="fx-page-head-text">
        <div className="fx-page-title">
          <Skeleton width={title} height={20} style={ON_LINE} />
        </div>
        <div className="fx-page-desc">
          <Skeleton width={description} height={12} style={ON_LINE} />
          {description > 340 ? (
            <span className="sm:hidden">
              <Skeleton width={description - 300} height={12} style={ON_LINE} />
            </span>
          ) : null}
        </div>
        {below ? (
          <div className="flex h-5 items-center">
            <Skeleton width={below} height={12} />
          </div>
        ) : null}
      </div>
      {actions.length ? (
        <div className="flex flex-wrap items-center gap-2">
          {actions.map((action, i) => {
            const [width, height] = typeof action === "number" ? [action, "var(--fx-control-h)"] : action;
            return <Skeleton key={i} width={width} height={height} />;
          })}
        </div>
      ) : null}
    </div>
  );
  return composition ? <HeadBand composition={composition}>{head}</HeadBand> : head;
}
