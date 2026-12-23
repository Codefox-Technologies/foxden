import Link from "next/link";
import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { formatZoneFor } from "@/common/time-zone";
import { displayDateFormat, formatDateAs, formatDateTimeAs } from "@/common/date-format";
import { hueFor, isHue, type Hue, type Tone } from "@/common/tones";
import { formatRelativeTime } from "@codefox/shared/format";
import type { Lead } from "@/modules/leads/service";
import { PagerLinks } from "@/components/pager-links";
import { WideRowClicks } from "@/components/wide-table";
import { buttonClass, Chip, type ButtonLook, type ChipTone } from "@brand/react/controls";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

export { Card, Field, Input, Select, Textarea } from "@brand/react/controls";
export { Button } from "./action-form";

export const cx = cn;

export function LinkButton({
  variant,
  size,
  className,
  ...props
}: ComponentProps<typeof Link> & ButtonLook) {
  return <Link className={buttonClass({ variant, size, className })} {...props} />;
}

// Fennec's tone words onto the suite chip's meanings. Exactly one chip per word in `common/tones.ts`.
const BADGE_TONE = {
  neutral: "quiet",
  accent: "accent",
  good: "success",
  warning: "warning",
  serious: "danger",
  outline: "neutral",
} as const satisfies Record<Tone, ChipTone>;

/** A meaning (`Tone`) or a categorical hue (`Hue`). */
export type BadgeTone = Tone | Hue;

export function Pager(props: {
  /** Without a query string. */
  path: string;
  /** The query parameter carrying the page number. */
  param: string;
  page: number;
  pageSize: number;
  total: number;
  /** Rows actually rendered on this page. */
  shown: number;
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
 * One hue per stage, the same everywhere. Nurture is parked, not ended, so it must not read as
 * disqualified's grey. The label stays with the caller: it comes from i18n.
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
 * Open stages by their place in the pipeline, won green and lost red. A seventh open stage is grey rather
 * than a repeat. A stage an admin gave a colour wears it.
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

export function OptionLabel({ label, tone }: { label: string; tone?: Tone | null }) {
  return tone ? <Badge tone={tone} className="fx-chip-dot">{label}</Badge> : <>{label}</>;
}

export function SourceBadge({ source, label }: { source: string; label?: string }) {
  return <Badge tone={hueFor(source)} className="capitalize">{label ?? source}</Badge>;
}

// The suite's data table (`.fx-table` in packages/brand/css/ui.css). No default min-width: a wide list
// names its own floor through `className`, which lands on the <table>, so the wrapper still scrolls it.
// `footer` puts the pager at the card's foot, under the rows that scroll; on a `fit-view` page the card is
// one height (globals.css).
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
   * How many of the team's own columns the list holds. Past a working width it scrolls sideways with the
   * tick (`fx-col-tick`) and the name (`fx-col-name`) kept on the left (globals.css), and the rest of a row
   * opens its record.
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

/** `menu` is a list heading's (components/list-columns.tsx), drawn after its label. */
export function Th({ children, className, menu, ...props }: ComponentProps<"th"> & { menu?: ReactNode }) {
  return (
    <th
      // So a screen reader knows which cells the heading labels. `props` spreads after it, so a row heading can
      // still override.
      scope="col"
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
    // Spread so a caller can pass `colSpan`. Row height and padding are `.fx-table td`'s.
    <td className={className} {...props}>
      {children}
    </td>
  );
}

/** The one mark for a value a record does not have, in every list cell and card fact. */
export function NoValue() {
  return <span className="text-[var(--fx-muted-soft)]">—</span>;
}

// A date reads in the instance's `date_format`, a time on the 24-hour clock. `locale` steers only
// `timeAgo`'s wording; do not feed it to `toLocale*`: Intl reads a bare "en" as en-US, which would flip
// every date to month-first and 12-hour.

/**
 * "just now", "1m ago". In a client component, print it in an element of its own with
 * `suppressHydrationWarning`: the server and the browser read the clock at different moments, and a text
 * mismatch makes React discard the server's HTML up to the nearest Suspense boundary, losing any click
 * made meanwhile. The flag covers that element's own text only, so it holds nothing else.
 */
export function timeAgo(date: Date | string | null | undefined, locale = "en"): string {
  return formatRelativeTime(date, { locale, style: "narrow" });
}

/**
 * In the instance's own format and zone (`common/time-zone.ts`). `locale` is accepted and deliberately not
 * passed on: the format is the instance's whatever the reader's language.
 */
export function formatDate(date: Date | string | null | undefined, locale = "en"): string {
  return formatDateAs(date, displayDateFormat(), formatZoneFor(date));
}

export function formatDateTime(date: Date | string | null | undefined, locale = "en"): string {
  return formatDateTimeAs(date, displayDateFormat(), formatZoneFor(date));
}

/** One rule for the badge on a deal and the bars on My Week's radar, so they never disagree. */
/** The team's `deal_warmth_bands`; by default below 30 cold and from 60 warm. */

// Defined in modules/deals/board-focus.ts, which the CSV export reads outside a page.
export { warmthBand } from "@/modules/deals/board-focus";

const WARMTH_TONE = { warm: "good", cooling: "warning", cold: "serious" } as const;

export function WarmthBadge({
  score,
  band,
  idleDays,
  labels,
}: {
  score: number;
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
