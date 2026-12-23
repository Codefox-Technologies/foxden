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

export { Button, Field, Input, Select } from "@brand/react/controls";

/**
 * **Never the carrier of its own value**: every call site puts the number beside it, which is why it is
 * `aria-hidden`. The fill needs 3:1 against the track (WCAG 1.4.11): the full token, never a tint.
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
  return <Meter inline label="Usage" aria-hidden value={Math.max(0, value)} max={max > 0 ? max : 1} tone={tone === "bad" ? "danger" : tone === "warn" ? "warning" : "accent"} />;
}

const BADGE_TONE = {
  neutral: "neutral",
  good: "success",
  warn: "warning",
  bad: "danger",
  brand: "accent",
} as const satisfies Record<string, ChipTone>;

/** `dot` is for a chip that reports a state, so the state is not carried by colour alone. */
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

/**
 * Scrolls inside its own box: the page body must never scroll sideways. `narrow` lowers the floor for a
 * half-width card, where the 38rem default would clip the last column at every width.
 */
export function TableWrap({
  children,
  narrow = false,
  stack = false,
}: {
  children: ReactNode;
  narrow?: boolean;
  stack?: boolean | "line";
}) {
  const nodes = Children.toArray(children);
  const caption = nodes.find(child => isValidElement(child) && child.type === "caption");
  const label = isValidElement<{ children: ReactNode }>(caption) ? caption.props.children : "Records";
  return <Table embedded caption={label} stack={stack} narrow={narrow} className="console-table">{nodes.filter(child => child !== caption)}</Table>;
}

export { Th, Td } from "@brand/react/Table";

/**
 * A failure is `role="alert"`, or a screen-reader user misses that their edit failed. tabIndex -1 so
 * `ActionForm` can move focus here.
 */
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

/** Never "2 hours ago": an operator matches an audit trail with other systems' logs. */
export function When({ value }: { value: Date | string | null }) {
  if (!value) return <span className="text-faint-fg">—</span>;
  const date = typeof value === "string" ? new Date(value) : value;
  // In UTC and saying so: the server's clock zone is not the reader's.
  return (
    <time dateTime={date.toISOString()} title={date.toISOString()} className="nums text-xs text-muted-fg">
      {formatDateTime(date, { timeZone: "UTC" })} UTC
    </time>
  );
}

export function Disclosure({
  summary,
  hint,
  flush = false,
  defaultOpen = false,
  children,
}: {
  summary: string;
  hint?: string;
  defaultOpen?: boolean;
  /** Drops the card chrome so it can be the last child of a `Card`, never a card inside a card. */
  flush?: boolean;
  children: ReactNode;
}) {
  return <Accordion flush={flush} defaultValue={defaultOpen ? "details" : undefined} items={[{ value: "details", title: summary, meta: hint, content: children }]} />;
}

export function Mono({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`font-mono text-xs text-muted-fg ${className}`}>{children}</span>;
}
