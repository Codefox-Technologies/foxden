import { Children, isValidElement, forwardRef } from "react";
import type { ComponentProps, ReactNode } from "react";
import { Accordion } from "@brand/react/Navigation";
import { Table } from "@brand/react/Table";
import { Alert, Meter } from "@brand/react/Notice";
import { Card as SuiteCard, Chip, type ChipTone } from "@brand/react/controls";
import { formatDateTime } from "@codefox/shared/format/index.ts";

export function Card(props: ComponentProps<typeof SuiteCard>) {
  return <SuiteCard {...props} ruled={props.ruled ?? (props.title || props.actions ? true : undefined)} />;
}

// The controls are the suite's (@codefox/brand react/controls, over ui.css),
// wearing the machine palette through the --fx-* block in globals.css.
export { Button, Field, Input, Select } from "@brand/react/controls";

/** Compatibility adapters over the Den library. Shared components own control
 * geometry, focus, responsive behavior and status vocabulary. */

/**
 * A proportional bar — a share of a total, or usage against a ceiling.
 *
 * **Never the carrier of its own value.** Every call site puts the number
 * itself beside it, which is why this is `aria-hidden`: the accessible answer
 * is the adjacent text, and announcing a percentage twice in two vocabularies
 * is worse than announcing it once. It is also why the bar may be dropped from
 * a narrow layout without losing anything.
 *
 * The fill is a graphic that carries meaning, so it is gated at 3:1 against the
 * track (WCAG 1.4.11) — the full token, never a dimmed tint of it.
 */
export function Bar({
  value,
  max,
  tone = "brand",
}: {
  value: number;
  max: number;
  tone?: "brand" | "warn" | "bad";
}) {
  // Inline: the track alone. The amount and its share are written beside every bar this draws.
  return <Meter inline label="Usage" aria-hidden value={Math.max(0, value)} max={max > 0 ? max : 1} tone={tone === "bad" ? "danger" : tone === "warn" ? "warning" : "accent"} />;
}

// The console's tone words (shared with Stat, Bar and Notice) onto the suite
// chip's meanings.
const BADGE_TONE = {
  neutral: "neutral",
  good: "success",
  warn: "warning",
  bad: "danger",
  brand: "accent",
} as const satisfies Record<string, ChipTone>;

/** `dot` puts the suite's status dot ahead of the word, for a chip that
 *  reports a state (active, revoked, failed) rather than names a thing, so the
 *  state is not carried by colour alone. */
export function Badge({
  tone = "neutral",
  dot = false,
  className,
  ...props
}: Omit<ComponentProps<typeof Chip>, "tone"> & { tone?: keyof typeof BADGE_TONE; dot?: boolean }) {
  return (
    <Chip
      tone={BADGE_TONE[tone]}
      className={dot ? `fx-chip-dot ${className ?? ""}` : className}
      {...props}
    />
  );
}

/** A table that scrolls horizontally *inside its own box*. The page body must
 *  never scroll sideways — a wide grants table on a laptop is the common case,
 *  not an edge one.
 *
 *  `narrow` lowers the floor for a table that lives in a half-width card. The
 *  38rem default is wider than a card in a two-column grid at any viewport
 *  those grids apply at, so a three-column table there scrolls sideways
 *  *forever* — the last column clipped at every width, which reads as a
 *  rendering bug rather than as scrollable content. */
export function TableWrap({
  children,
  narrow = false,
  stack = false,
}: {
  children: ReactNode;
  narrow?: boolean;
  /** Stack records on small screens using the shared table's cell labels; `"line"` folds each row to one line, as
   *  the console's other tables do. */
  stack?: boolean | "line";
}) {
  const nodes = Children.toArray(children);
  const caption = nodes.find(child => isValidElement(child) && child.type === "caption");
  const label = isValidElement<{ children: ReactNode }>(caption) ? caption.props.children : "Records";
  return <Table embedded caption={label} stack={stack} narrow={narrow} className="console-table">{nodes.filter(child => child !== caption)}</Table>;
}

export { Th, Td } from "@brand/react/Table";

/** Result of a server action, rendered above the form that produced it: the
 *  brand Alert, over the console's tone words. A failure is announced
 *  assertively (`role="alert"`): a "status" (polite) role lets a screen-reader
 *  or keyboard-only owner miss that their edit silently failed. It stays
 *  focusable (tabIndex -1) so `ActionForm` can move focus here after a failed
 *  submission, never in the tab order otherwise. */
const NOTICE_TONE = { good: "success", bad: "danger", warn: "warning" } as const;
export const Notice = forwardRef<HTMLDivElement, { tone: "good" | "bad" | "warn"; children: ReactNode }>(
  function Notice({ tone, children }, ref) {
    return (
      <Alert ref={ref} className="notice-in" tone={NOTICE_TONE[tone]} live={tone === "bad" ? "assertive" : "polite"}>
        {children}
      </Alert>
    );
  },
);

/** Short, absolute, and unambiguous. Never "2 hours ago": an operator reading
 *  an audit trail needs to correlate with logs from other systems. */
export function When({ value }: { value: Date | string | null }) {
  if (!value) return <span className="text-faint-fg">—</span>;
  const date = typeof value === "string" ? new Date(value) : value;
  // The suite's house format, in UTC and saying so: the server's clock zone is not the reader's.
  return (
    <time dateTime={date.toISOString()} title={date.toISOString()} className="nums text-xs text-muted-fg">
      {formatDateTime(date, { timeZone: "UTC" })} UTC
    </time>
  );
}

/** A less frequent form, folded behind the shared Accordion. */
export function Disclosure({
  summary,
  hint,
  flush = false,
  defaultOpen = false,
  children,
}: {
  summary: string;
  hint?: string;
  /** Start open: the form is the next thing to do (no AI provider yet), not a less frequent one. */
  defaultOpen?: boolean;
  /**
   * Drop the disclosure's own card chrome so it can sit as the last child of a
   * `Card`, as that card's footer.
   *
   * This exists so a table and the form that edits it can be one object rather
   * than two stacked blocks — the same reasoning as `/people`, where access is
   * edited on the row instead of a page away. Without it the only way to nest
   * them is a card inside a card, which is never the answer.
   */
  flush?: boolean;
  children: ReactNode;
}) {
  return <Accordion flush={flush} defaultValue={defaultOpen ? "details" : undefined} items={[{ value: "details", title: summary, meta: hint, content: children }]} />;
}

export function Mono({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`font-mono text-xs text-muted-fg ${className}`}>{children}</span>;
}
