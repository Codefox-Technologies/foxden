import Link from "next/link";
import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { formatZoneFor } from "@/common/time-zone";
import { displayDateFormat, formatDateAs, formatDateTimeAs } from "@/common/date-format";
import { hueFor, isHue, type Hue, type Tone } from "@/common/tones";
import { formatRelativeTime } from "@codefox/shared/format";
import type { Lead } from "@/modules/leads/service";
import type { WarmthBands } from "@/modules/deals/board-focus";
import { PagerLinks } from "@/components/pager-links";
import { WideRowClicks } from "@/components/wide-table";
import { buttonClass, Chip, type ButtonLook, type ChipTone } from "@brand/react/controls";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

// The controls are the suite's (@codefox/brand react/controls, over ui.css).
// This module keeps the import path every page already uses.
export { Card, Field, Input, Select, Textarea, type ButtonProps } from "@brand/react/controls";
// Fennec's own: the suite's button plus its form's pending state (action-form.tsx).
export { Button } from "./action-form";

/**
 * App-level UI kit: the suite's controls re-exported, plus the pieces only
 * Fennec draws. Brand: Fennec (cool neutrals + the indigo accent, Dorian's
 * palette).
 */

export const cx = cn;

/** A Next `<Link>` wearing a button. Outlined unless told otherwise, like `Button`. */
export function LinkButton({
  variant,
  size,
  className,
  ...props
}: ComponentProps<typeof Link> & ButtonLook) {
  return <Link className={buttonClass({ variant, size, className })} {...props} />;
}

// Fennec's tone words (shared with StatTile and the pages' own status maps,
// and the colours a configured option or stage can be given) onto the suite
// chip's meanings. Exactly one chip per word in `common/tones.ts`.
export const BADGE_TONE = {
  neutral: "quiet",
  accent: "accent",
  good: "success",
  warning: "warning",
  serious: "danger",
  outline: "neutral",
} as const satisfies Record<Tone, ChipTone>;

/** What a badge can wear: a meaning (`Tone`) or a categorical hue (`Hue`). */
export type BadgeTone = Tone | Hue;

/**
 * Offset pager for a list rendered from `?<param>=` on a detail page.
 *
 * Extracted because the partner page and the deal page carried the same twenty
 * lines character-for-character — the same range arithmetic, the same arrow
 * glyphs, the same hover class — and had already started to diverge, which is
 * how one of them gets a fix and the other does not.
 *
 * It also clamps, which neither copy did. The page number came straight from
 * the query string with no upper bound, so `?po=99` on a partner with 60
 * payouts rendered the empty state and, directly under it, "4951–4950 of 60"
 * with a live Newer link — an inverted range, reachable by editing the URL or
 * by following a bookmark after payouts were deleted. A page past the end now
 * reports what it actually shows and offers the way back.
 */
export function Pager(props: {
  /** Path to link to, without a query string. */
  path: string;
  /** Query parameter carrying the page number. */
  param: string;
  page: number;
  pageSize: number;
  total: number;
  /** Rows actually rendered on this page. */
  shown: number;
  /** Overrides the "1–50 of 60" line — the Reports tabs say "Page 1 of 5", translated. */
  label?: string;
  newerLabel?: React.ReactNode;
  olderLabel?: React.ReactNode;
}) {
  return <PagerLinks {...props} />;
}

export function Badge({ tone = "neutral", className, ...props }: Omit<ComponentProps<typeof Chip>, "tone"> & { tone?: BadgeTone }) {
  return isHue(tone)
    ? <Chip className={cn("tag", `tag-${tone}`, className)} {...props} />
    : <Chip tone={BADGE_TONE[tone]} className={className} {...props} />;
}

/**
 * Lead status → badge colour: one hue per stage (Dorian), the same in
 * the leads table, the lead page, the contact and company pages and the
 * reports' lists, so a stage is told at a glance and New no longer looks like
 * Outreach attempted. Converted is the green of a good outcome; nurture is
 * parked, not ended, so it must not read as disqualified's grey. Label stays
 * with the caller: it comes from i18n.
 */
const LEAD_STATUS_HUE: Record<string, Hue> = {
  [STAGE_KEY.start]: "blue",
  [STAGE_KEY.attempted]: "yellow",
  [STAGE_KEY.reached]: "teal",
  [STAGE_KEY.meeting_booked]: "purple",
  [STAGE_KEY.meeting_held]: "pink",
  [STAGE_KEY.converted]: "green",
  [STAGE_KEY.parked]: "orange",
  [STAGE_KEY.disqualified]: "gray",
};

export function leadStatusTone(status: Lead["status"]): BadgeTone {
  return LEAD_STATUS_HUE[status] ?? "neutral";
}

/**
 * An opportunity's stages → their hues (Dorian): the open stages by
 * their place in the pipeline (blue, teal, purple, pink, orange, yellow), won
 * green and lost red. A seventh open stage is grey rather than a repeat. A
 * stage an admin gave a colour wears it (Corwin), and the others keep
 * the hue of their place.
 */
const OPEN_STAGE_HUES: readonly Hue[] = ["blue", "teal", "purple", "pink", "orange", "yellow"];

export function stageHues(
  stages: readonly { id: string; position: number; isWon: boolean; isLost: boolean; color?: Hue | null }[],
): Map<string, Hue> {
  let open = 0;
  return new Map(
    [...stages]
      .sort((a, b) => a.position - b.position)
      .map((s): [string, Hue] => {
        const placed = s.isWon ? "green" : s.isLost ? "red" : (OPEN_STAGE_HUES[open++] ?? "gray");
        return [s.id, s.color ?? placed];
      }),
  );
}

/**
 * A lead source or company size as Settings → Picklists dressed it (Corwin):
 * a chip in its colour when it has one, else the plain words it
 * always was.
 */
export function OptionLabel({ label, tone }: { label: string; tone?: Tone | null }) {
  return tone ? <Badge tone={tone} className="fx-chip-dot">{label}</Badge> : <>{label}</>;
}

/** A source (or a channel) wears its own hue, the same wherever it is named. */
export function SourceBadge({ source, label }: { source: string; label?: string }) {
  return <Badge tone={hueFor(source)} className="capitalize">{label ?? source}</Badge>;
}

// It is the suite's data table (`.fx-table-wrap` / `.fx-table` in
// packages/brand/css/ui.css): a card lifted off the ground by its shadow, a
// sticky head in the house micro-label on the accent-tinted surface
// (`--fx-head-h`, 36px), 44px rows (`--fx-row-h`; 56px with a second line) on
// 8/14 cells (`--fx-cell-py`/`--fx-cell-px`), and the row hover — which lives
// here rather than on every `<tr>` in eleven lists. Rows ran ~45px for one
// line and ~61px for two on 12/16 cells under a flat grey head, on a card with
// no depth — so a list read as one cream rectangle.
//
// There is no default min-width any more. A flat 680px made a three-column
// settings table scroll sideways on a phone; a wide list names its own floor
// through `className`, which lands on the <table>, not the scroll wrapper, so
// the wrapper still scrolls it.
//
// `footer` (a list page's `Pager`) makes the table a card with the pager at its
// foot, under the rows that scroll; on a `fit-view` page that card is one
// height whatever the list holds (globals.css).
export function Table({
  children,
  className,
  footer,
  wide,
}: {
  children: ReactNode;
  className?: string;
  footer?: ReactNode;
  /**
   * A list that may grow wide (Corwin): how many of the team's own
   * columns it holds. Past a working width it scrolls sideways in its frame
   * with the tick (`fx-col-tick`) and the name (`fx-col-name`) kept on the
   * left (globals.css), and the rest of a row opens its record.
   */
  wide?: number;
}) {
  const table = (
    <div className="fx-table-wrap">
      <table
        className={cn("fx-table", wide !== undefined && "fx-table-wide", className)}
        style={wide !== undefined ? ({ "--wide-cols": wide } as CSSProperties) : undefined}
      >
        {children}
      </table>
      {wide !== undefined ? <WideRowClicks /> : null}
    </div>
  );
  if (footer === undefined) return table;
  return (
    <div className="fx-table-card">
      {table}
      <div className="fx-table-foot">{footer}</div>
    </div>
  );
}

/** `menu` is a list heading's ⋯ (components/list-columns.tsx), drawn after its label. */
export function Th({ children, className, menu, ...props }: ComponentProps<"th"> & { menu?: ReactNode }) {
  return (
    <th
      // Every heading in the app is a column heading, and not one carried a
      // scope — so a screen reader had to guess which cells each one labels, on
      // tables up to eleven columns wide. Defaulted rather than required,
      // because the call sites are the same shape 112 times over; `props`
      // spreads after it, so a row heading can still override.
      scope="col"
      // Height, padding, the micro-label and the tinted ground are
      // `.fx-table th`'s; a caller adds only alignment or a width.
      className={className}
      {...props}
    >
      {children}
      {menu}
    </th>
  );
}

export function Td({ children, className, ...props }: ComponentProps<"td">) {
  return (
    // Spread, as `Th` already does — without it there was no way to pass
    // `colSpan`, so every "nothing here" row in the app was one cell sitting
    // under the first column of a six-column table rather than a line across it.
    // Row height and the 8/14 cell are `.fx-table td`'s.
    <td className={className} {...props}>
      {children}
    </td>
  );
}

/**
 * The one mark for a value a record does not have, in every list cell and
 * card fact. Lists drew a dash in three different greys beside "Region not
 * set" and "Source not set", so a gap read as data (Dorian).
 */
export function NoValue() {
  return <span className="text-[var(--fx-muted-soft)]">—</span>;
}

// ── Time & date helpers ──────────────────────────────────────────────
// A date reads in the instance's `date_format` (DD/MM/YYYY unless an admin
// chose another, `common/date-format.ts`), a time on the 24-hour clock, for
// everybody. `locale` steers only `timeAgo`'s relative wording; do not feed it
// to `toLocale*`. LOCALES is ["en"] and Intl reads a bare "en" as en-US, so
// threading it through would flip every date in the app to month-first and 12-hour.

/**
 * How long ago, in `locale`'s words: "just now", "1m ago".
 *
 * In a client component, print it in an element of its own with
 * `suppressHydrationWarning`. The server and the hydrating browser read the
 * clock at different moments, and a row that turned from "just now" to "1m ago"
 * in between is a text mismatch (React error #418): React discards the server's
 * HTML up to the nearest Suspense boundary, usually the page's loading.tsx, and
 * draws it again, losing any click made meanwhile ("New lead" opened nothing).
 * The server's wording stands until the next render. The flag reaches that
 * element's own text and no deeper, so the element holds nothing else. A server
 * component draws it once and needs none of this.
 */
export function timeAgo(date: Date | string | null | undefined, locale = "en"): string {
  return formatRelativeTime(date, { locale, style: "narrow" });
}

/**
 * A date in the instance's date format, in the instance's own zone.
 *
 * `locale` is accepted and deliberately not passed on: the format is the
 * instance's ("14/09/2026" by default) whatever the reader's language. It
 * stays in the signature because every call site already threads next-intl's
 * locale through and dropping it would be a wide diff for no behaviour.
 *
 * The `timeZone` is the part that was missing. Without it this rendered in
 * whatever zone the runtime happened to be in — UTC on the server, the
 * reader's laptop in a client component — so one instant could print as two
 * different dates in the same app. See `common/time-zone.ts`.
 */
export function formatDate(date: Date | string | null | undefined, locale = "en"): string {
  return formatDateAs(date, displayDateFormat(), formatZoneFor(date));
}

export function formatDateTime(date: Date | string | null | undefined, locale = "en"): string {
  return formatDateTimeAs(date, displayDateFormat(), formatZoneFor(date));
}

/**
 * Which warmth band a score falls in. One rule, because two things draw it —
 * the badge on a deal and the bars on My Week's radar — and a deal that read
 * "cooling" on one and was coloured cold on the other would be two answers.
 */
/**
 * Where a deal's warmth turns cold and warm (DEAL-10, the configuration plan's
 * Day 6): the team's `deal_warmth_bands`, changed by the pencil on the pipeline
 * summary. The defaults, below 30 cold and from 60 warm, are what the code held.
 */

// Defined beside the bands in modules/deals/board-focus.ts (the CSV export reads it outside a page).
export { warmthBand } from "@/modules/deals/board-focus";

/** The tone each band wears, in the vocabulary Badge and the chart kit share. */
const WARMTH_TONE = { warm: "good", cooling: "warning", cold: "serious" } as const;

/** Deal warmth: magnitude on the brand ramp; labels supplied by caller (i18n). */
export function WarmthBadge({
  score,
  band,
  idleDays,
  labels,
}: {
  score: number;
  /** Its band by the team's `deal_warmth_bands`, worked out where the settings are read. */
  band: "warm" | "cooling" | "cold";
  idleDays: number;
  labels?: { warm: string; cooling: string; cold: string; idle: string };
}) {
  const fallback = { warm: "warm", cooling: "cooling", cold: "cold", idle: `${idleDays}d idle` };
  const l = labels ?? fallback;
  const tone = WARMTH_TONE[band];
  const label = l[band];
  return (
    <Badge tone={tone} title={`${score}/100`}>
      {label}
      {idleDays > 0 ? ` · ${l.idle}` : ""}
    </Badge>
  );
}
