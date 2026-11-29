import type { ReactNode } from "react";
import { Skeleton } from "@brand/react/Skeleton";
import { HeadBand, type HeadBandProps } from "@brand/react/Frame";
import { SkeletonWords } from "./skeleton-words";

/**
 * A `ListFilterBar` (components/list-filter-bar.tsx) before it has loaded.
 *
 * Not the suite's `SkeletonFilterBar`, which wears `fx-card` and 12px of
 * padding: Fennec's bar deliberately dropped its frame, so the primitive
 * reserves ~26px of border and padding that never arrives and every list under
 * it settles that much too high. This one is drawn the way the bar is — no
 * frame, the same gap, the same `mb-4`, and a search box with `SearchInput`'s
 * own sizing, so on a phone it takes a row to itself as the real one does. The
 * lasting fix is a frameless option on `SkeletonFilterBar`, but that primitive
 * is shared by six products and not this app's to change.
 */
export function ListFilterBarSkeleton({
  search = true,
  controls = [96],
  className = "mb-4",
}: {
  /** Whether the bar opens on a search box. Tasks, the dashboard and Automation have none. */
  search?: boolean;
  /**
   * The width of each control after it, in order: a `FilterMenu` is ~96px, a
   * `Segmented` as wide as its options.
   */
  controls?: readonly number[];
  /** The bar's own margin, as `ListFilterBar` takes it; `""` inside a `space-y-*` stack. */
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

/**
 * A settings screen's header (`SettingsPageHeader`) before it has loaded: the
 * icon and the title, the one-line description beside them (under them once
 * there is no room), on the row the real one takes, at its line heights, so
 * the first card does not move when the screen lands (Corwin). Given the
 * screen's words and buttons it draws them; without, a title of the width given.
 */
export function SettingsHeaderSkeleton({
  titleWidth = 192,
  words,
  actions = [],
}: {
  titleWidth?: number;
  /**
   * The screen's own name and line, when the skeleton knows them: drawn as
   * their words in outline in the header's own type, they take the room and
   * wrap where the real ones do (most lines run to two or four on a phone).
   */
  words?: { title: string; description: string };
  /**
   * The screen's buttons on the right, as widths: a `sm` one (a link) is the
   * small control height, the rest the default; both 44px on a phone, where
   * they wrap under the line.
   */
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

/**
 * A `SettingsSection` before it has loaded: the ruled head (the name and its
 * line, at their own heights) over a `p-5` body of lines, or over `children`
 * when the screen knows its body's shape.
 */
export function SettingsSectionSkeleton({
  lines = 3,
  action,
  children,
}: {
  lines?: number;
  /** The width of a control beside the name, if the section has one. */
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

/**
 * A `StatCard` before it has loaded: the label, the figure, and — when the tile
 * has one — the hint line under it. The heights are the tile's own, so a strip
 * of these resolves into a strip of tiles without moving. Only the widths vary
 * between pages (a count is narrower than a money amount), so only they are
 * taken.
 */
export function StatCardSkeleton({
  label = 88,
  value = 64,
  hint,
}: {
  label?: number;
  value?: number;
  /** The hint line's width; leave it out for a tile that has none. */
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

/**
 * A page's head (`fx-page-head`) before it has loaded, in the head's own
 * classes, so the title and its line sit at the real line heights and the
 * actions row is as tall as its tallest control (Corwin). The suite's
 * `SkeletonHeader` stacks the title over a 16px line and gives every action
 * the same 112px, which is neither of Fennec's heads.
 */
export function PageHeadSkeleton({
  title = 176,
  description = 280,
  below,
  actions = [],
  composition,
}: {
  title?: number;
  description?: number;
  /** A third line in the text column (a link under the title), as wide as given. */
  below?: number;
  /** Each control on the right, as a width (a button, the control height: 36px, 44px on a phone) or a width and height (a 38px filter menu, a 40px segmented control). */
  actions?: Array<number | readonly [number, number | string]>;
  /** The page's head band (canon 4.1), so the wash is there before the page lands. */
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
          {/* A line longer than a phone is wide runs to two there. */}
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
            // A button is the control height, which is touch-sized (44px) on a phone.
            const [width, height] = typeof action === "number" ? [action, "var(--fx-control-h)"] : action;
            return <Skeleton key={i} width={width} height={height} />;
          })}
        </div>
      ) : null}
    </div>
  );
  return composition ? <HeadBand composition={composition}>{head}</HeadBand> : head;
}
