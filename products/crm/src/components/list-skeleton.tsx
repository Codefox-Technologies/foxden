"use client";

import { Suspense, type CSSProperties, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { Loading, Skeleton } from "@brand/react/Skeleton";
import { HeadBand, type HeadBandProps } from "@brand/react/Frame";
import { cn } from "@/lib/utils";
import boardStyles from "@/app/(crm)/deals/opportunities.module.css";
import own from "@/components/record-board.module.css";
import { calendarRange } from "@/modules/calendar/days";

/**
 * A bucket list before it has loaded, drawn with the list's own classes so the
 * swap to the rows moves nothing (Corwin: "some screens' skeletons,
 * loadings and even errors are not aligned with the real data in width and
 * spacing"). Every list is the same column: the page head, the filter bar with
 * its view switch, the underlined tabs, the results line, then the table, the
 * cards or the board, whichever the URL's `view` asks for. Each band wears the
 * real one's classes (`fx-page-head`, the `Segmented` tray and underline, the
 * results line's `py-3`, `fx-table-card`, the board's own CSS module), so a
 * change to the page's chrome carries to its skeleton; only the widths of the
 * words, which the skeleton cannot know, are passed in.
 */

type ListSkeletonView = "table" | "compact" | "cards" | "board" | "calendar";

interface ListSkeletonShape {
  /** The title's and the meta line's widths. */
  head: readonly [title: number, desc: number];
  /** A band between the head and the bar (the Win-Back hub's reasons and months). */
  summary?: ReactNode;
  /** Each header button's width; a negative one is desktop only (`fx-desktop-only`). */
  actions: readonly number[];
  /** The Filter menu's width (79 bare). Leads opens on a chip, so it is wider. */
  filter?: number;
  /** The views the switch offers, in order; the first is the default unless `defaultView` says. */
  views: readonly ListSkeletonView[];
  defaultView?: ListSkeletonView;
  /** The view switch's width, and whether it stays on a phone (Leads). */
  viewSwitch: number;
  viewSwitchOnMobile?: boolean;
  /** Each tab's width. */
  tabs: readonly number[];
  /**
   * The results line's words: left, and right when there is one. A width is a
   * bar; anything else is the words themselves in outline (`SkeletonWords`, a
   * fixed note such as Win-Back's order), in the line's own type, so a line
   * that runs to two on a phone does here too.
   */
  results: readonly (number | ReactNode)[];
  /** The table's columns and its row height (a list with second lines is taller). */
  table: { columns: number; row: number; head?: number };
  /** The compact table, where the list has one. */
  compact?: { columns: number; row: number; head?: number };
  /** A card's height in the Cards view. */
  card?: number;
  /** The Cards view's own shape, where it is not `RecordCards` (the Leads deck). */
  cards?: ReactNode;
  /** The board's columns under its default grouping, and a card's height on it. */
  board?: { columns: number; card: number };
}

const VIEW_GAP = 8;

/** The list's loading.tsx: reads `view` off the URL, so Cards loads as cards and Board as a board. */
export function ListSkeleton(shape: ListSkeletonShape) {
  return (
    <Suspense fallback={<ListSkeletonFor shape={shape} view={shape.defaultView ?? shape.views[0] ?? "table"} />}>
      <FromUrl shape={shape} />
    </Suspense>
  );
}

function FromUrl({ shape }: { shape: ListSkeletonShape }) {
  const search = useSearchParams();
  const asked = search.get("view");
  const view = shape.views.find((v) => v === asked) ?? shape.defaultView ?? shape.views[0] ?? "table";
  return <ListSkeletonFor shape={shape} view={view} weeks={calendarWeeks(search)} />;
}

function ListSkeletonFor({ shape, view, weeks = 5 }: { shape: ListSkeletonShape; view: ListSkeletonView; weeks?: number }) {
  return (
    <Loading>
      <div className={cn("mx-auto w-full max-w-[1360px]", view !== "cards" && view !== "calendar" && "fit-view")}>
        <PageHeadSkeleton composition="collection" title={shape.head[0]} desc={shape.head[1]} actions={shape.actions} />
        {shape.summary}
        <div className="mb-4 flex flex-wrap items-center" style={{ gap: VIEW_GAP }}>
          {/* Touch-sized on a phone, as the search box and the filter pills are. */}
          <Skeleton width="auto" className="h-11 min-w-0 flex-1 max-sm:basis-full sm:h-9 sm:min-w-[15rem]" />
          <Skeleton width={shape.filter ?? 79} className="h-[46px] sm:h-[38px]" />
          <div className={cn("ms-auto", !shape.viewSwitchOnMobile && "max-sm:hidden")}>
            <Skeleton width={shape.viewSwitch} height={40} style={{ borderRadius: 12 }} />
          </div>
        </div>
        <TabsSkeleton widths={shape.tabs} />
        <div className="flex flex-wrap items-center justify-between gap-2 py-3">
          {shape.results.map((w, i) =>
            typeof w === "number" ? (
              <Skeleton key={i} width={w} height={20} style={{ maxWidth: "100%" }} />
            ) : (
              <p key={i} className="text-xs">
                {w}
              </p>
            ),
          )}
        </div>
        {view === "calendar" ? (
          <CalendarSkeleton weeks={weeks} />
        ) : view === "cards" ? (
          (shape.cards ?? <CardsSkeleton height={shape.card ?? 240} />)
        ) : view === "board" && shape.board ? (
          <BoardSkeleton {...shape.board} />
        ) : (
          <TableSkeleton {...(view === "compact" && shape.compact ? shape.compact : shape.table)} />
        )}
      </div>
    </Loading>
  );
}

/** A phone's page column (390px less its gutters), which decides where a meta line wraps. */
const PHONE_COLUMN = 358;
/** The meta's line height (14px at 1.4). */
const DESC_LINE = 19.6;

/**
 * `fx-page-head` before it has loaded: the title (its 31px line) and its meta
 * on one line, the buttons at the right, touch-sized on a phone as they are.
 * On a phone a meta that does not fit beside the title takes rows of its own,
 * as many as its words need, so the bar under it lands where the page's does.
 */
export function PageHeadSkeleton({ title, desc, actions = [], composition, children }: {
  title: number;
  desc?: number;
  actions?: readonly number[];
  /** The page's head band (canon 4.1), so the wash is there before the page lands. */
  composition?: HeadBandProps["composition"];
  /** What the band holds under the head (a scope line, the figures), in outline. */
  children?: ReactNode;
}) {
  const phoneLines = desc && title + 12 + desc > PHONE_COLUMN ? Math.ceil(desc / PHONE_COLUMN) : 0;
  const head = (
    <div className="fx-page-head">
      {/* The title's and meta's own classes, so they share one line as the words do. */}
      <div className="fx-page-head-text">
        <Skeleton width={title} height={31} className="fx-page-title" />
        {desc ? (
          <Skeleton width={desc} height={16} className={cn("fx-page-desc", phoneLines && "max-sm:hidden")} style={{ maxWidth: "100%" }} />
        ) : null}
        {phoneLines ? <DescLines lines={phoneLines} className="sm:hidden" /> : null}
      </div>
      {actions.length ? (
        <div className="flex flex-wrap items-center gap-2">
          {actions.map((w, i) => (
            <Skeleton key={i} width={Math.abs(w)} className={cn("h-11 sm:h-9", w < 0 && "fx-desktop-only")} />
          ))}
        </div>
      ) : null}
    </div>
  );
  return composition ? <HeadBand composition={composition}>{head}{children}</HeadBand> : <>{head}{children}</>;
}

/** A meta line wrapped onto rows of its own under the title (no `fx-page-desc`, so it takes the full width). */
function DescLines({ lines, className, style }: { lines: number; className?: string; style?: CSSProperties }) {
  return (
    <div className={cn("flex flex-col justify-center", className)} style={{ height: lines * DESC_LINE, gap: DESC_LINE - 14, ...style }}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} width={i === lines - 1 && lines > 1 ? "55%" : "100%"} height={14} />
      ))}
    </div>
  );
}

/** The underlined `Segmented` row: its rule, its tabs (46px, 42px on a phone). */
export function TabsSkeleton({ widths }: { widths: readonly number[] }) {
  return (
    <div className="-mx-1 flex gap-1 overflow-hidden border-b border-border/60 px-1">
      {widths.map((w, i) => (
        <div key={i} className="-mb-px flex h-[42px] shrink-0 items-center px-2 sm:h-[46px] sm:px-3">
          <Skeleton width={w - 24} height={16} />
        </div>
      ))}
    </div>
  );
}

/** `Table` with its card: the head at the chassis' height, rows at the list's own. */
export function TableSkeleton({ columns, row, head }: { columns: number; row: number; head?: number }) {
  return (
    <div className="fx-table-card">
      <div className="fx-table-wrap" style={{ overflow: "hidden" }}>
        <table className="fx-table">
          <thead>
            <tr>
              {Array.from({ length: columns }, (_, c) => (
                <th key={c} style={head ? { height: head } : undefined}>
                  <Skeleton width={c === 0 ? 96 : 64} height={12} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 16 }, (_, r) => (
              <tr key={r}>
                {Array.from({ length: columns }, (_, c) => (
                  <td key={c} style={{ height: row }}>
                    <Skeleton width={CELL[(r + c) % CELL.length]} height={14} style={{ maxWidth: "100%" }} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const CELL = [128, 96, 152, 80, 112, 64];

/** `RecordCards`: the same grid, cards the list's own height. */
export function CardsSkeleton({ height, count = 6 }: { height: number; count?: number }) {
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="fx-card flex flex-col gap-3 p-4" style={{ height }}>
          <div className="flex items-start gap-3">
            <Skeleton width={40} height={40} pill style={{ flex: "none" }} />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton width="60%" height={16} />
              <Skeleton width="80%" height={12} />
            </div>
          </div>
          <div className="flex gap-1.5">
            <Skeleton width={72} height={20} pill />
            <Skeleton width={64} height={20} pill />
          </div>
          <div className="mt-auto grid grid-cols-2 gap-x-3 gap-y-2 border-t border-border/60 pt-3">
            {[0, 1, 2, 3].map((f) => (
              <Skeleton key={f} width="70%" height={12} />
            ))}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** `RecordBoard`: the Group by row, the stage map (from 1280px), then the columns at full height. */
function BoardSkeleton({ columns, card }: { columns: number; card: number }) {
  return (
    <div className={own.host}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <Skeleton width={180} height={30} />
        <Skeleton width={300} height={12} className="max-sm:hidden" />
      </div>
      <div className={boardStyles.map}>
        {Array.from({ length: columns }, (_, i) => (
          <Skeleton key={i} width={96} height={26} pill />
        ))}
      </div>
      <div className={boardStyles.boardFrame}>
        <div className={boardStyles.board} data-board>
          {Array.from({ length: columns }, (_, c) => (
            <section key={c} className={boardStyles.column} data-col>
              <header className="px-3 pt-2.5 pb-2.5">
                <Skeleton width={120} height={24} pill />
              </header>
              <div className="flex min-h-24 flex-1 flex-col gap-2 px-2 pb-2">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="fx-card space-y-2 p-3" style={{ height: card }}>
                    <Skeleton width="70%" height={14} />
                    <Skeleton width="50%" height={12} />
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * How many rows the calendar the address asks for draws: one for a `week`,
 * else the weeks of its `month` (this browser's month when it names none,
 * which is the business one but for a few hours a month).
 */
export function calendarWeeks(search: URLSearchParams): number {
  const today = new Date().toLocaleDateString("en-CA");
  return calendarRange({ month: search.get("month") ?? undefined, week: search.get("week") ?? undefined }, today).weeks.length;
}

/** `RecordCalendar`: its bar (the arrows, Today and the title; the Date menu and Month or Week), the hint line, then the grid, or the agenda on a phone. */
export function CalendarSkeleton({ weeks }: { weeks: number }) {
  const week = weeks === 1;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          {/* Touch-sized on a phone, as the buttons are. */}
          <Skeleton width={38} className="h-11 sm:h-[30px]" />
          <Skeleton width={56} className="h-11 sm:h-[30px]" />
          <Skeleton width={38} className="h-11 sm:h-[30px]" />
          <Skeleton width={week ? 250 : 130} height={24} className="ms-1" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton width={150} className="h-11 sm:h-[30px]" />
          <Skeleton width={128} height={40} style={{ borderRadius: 12 }} />
        </div>
      </div>
      <div className="mb-2 flex h-5 items-center">
        <Skeleton width={260} height={12} className="max-sm:hidden" />
      </div>
      <div className="fx-card overflow-hidden max-sm:hidden">
        <div className="grid grid-cols-7 border-b border-border bg-secondary/40">
          {Array.from({ length: 7 }, (_, d) => (
            <div key={d} className="flex h-8 items-center px-2">
              <Skeleton width={28} height={12} />
            </div>
          ))}
        </div>
        {Array.from({ length: weeks }, (_, w) => (
          <div key={w} className="grid grid-cols-7 border-b border-border/60 last:border-b-0">
            {Array.from({ length: 7 }, (_, d) => (
              <div key={d} className={cn("flex flex-col gap-1 border-r border-border/60 p-1.5 last:border-r-0", week ? "min-h-[24rem]" : "min-h-[7.5rem]")}>
                <Skeleton width={24} height={24} pill />
                {(w + d) % 3 === 0 ? <Skeleton width="85%" height={26} /> : null}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="space-y-4 sm:hidden">
        {[0, 1, 2].map((i) => (
          <div key={i}>
            <Skeleton width={150} height={12} className="mb-2" />
            <div className="flex flex-col gap-1.5">
              <Skeleton height={44} />
              <Skeleton height={44} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** A list's way back over a form page (`← Leads`): one line of small text. */
export function BackLinkSkeleton({ width = 64 }: { width?: number }) {
  return (
    <div className="flex h-5 w-fit items-center">
      <Skeleton width={width} height={12} />
    </div>
  );
}

/**
 * A list's CSV import (`components/csv-import.tsx`) before it has loaded: the
 * way back, the heading with its two-line description, the numbered steps,
 * then the upload card (its head on a rule, the drop zone beside the notes).
 */
export function ImportPageSkeleton({
  back,
  title,
  steps,
  phoneLines = 3,
}: {
  back: number;
  title: number;
  steps: readonly number[];
  /** The description's lines on a phone. */
  phoneLines?: number;
}) {
  return (
    <Loading>
      <div className="mx-auto w-full max-w-[1360px] space-y-5">
        <HeadBand composition="workspace">
          <BackLinkSkeleton width={back} />
          <div className="fx-page-head">
            {/* Inline: the head's own `align-items: baseline` is unlayered, so it beats a utility. */}
            <div className="fx-page-head-text" style={{ alignItems: "flex-start" }}>
              <Skeleton width={title} height={28} className="fx-page-title" style={{ marginTop: 2 }} />
              {/* Two lines beside the title, as the description wraps; three under it on a phone. */}
              <DescLines lines={2} className="fx-page-desc w-[473px] max-w-full max-sm:hidden" style={{ marginTop: 9 }} />
              <DescLines lines={phoneLines} className="sm:hidden" />
            </div>
          </div>
        </HeadBand>
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {steps.map((w, i) => (
              <div key={i} className="flex items-center gap-2">
                {i > 0 ? <span aria-hidden className="h-px w-5 bg-border sm:w-10" /> : null}
                <Skeleton width={24} height={24} pill />
                <Skeleton width={w} height={12} />
              </div>
            ))}
          </div>
          <div className="fx-card overflow-hidden">
            <div className="flex items-center border-b border-border px-5 py-3.5">
              <Skeleton width={128} height={24} />
            </div>
            <div className="grid gap-6 p-5 lg:grid-cols-[minmax(0,1fr)_340px]">
              <Skeleton height={268} style={{ borderRadius: 12 }} />
              <div className="fx-skel-stack" style={{ gap: 12 }}>
                <Skeleton width={180} height={20} />
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="fx-skel-stack border-b border-border pb-3" style={{ gap: 6 }}>
                    <Skeleton width={120} height={12} />
                    <Skeleton height={12} />
                    <Skeleton width="70%" height={12} />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </Loading>
  );
}
