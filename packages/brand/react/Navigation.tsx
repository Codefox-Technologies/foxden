import { useId, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { cx } from "./cx";
import { HOUSE_LOCALE } from "./locale-defaults";
import { NAVIGATION_MESSAGES, type NavigationMessages } from "./messages/navigation";
import { Icon } from "./icons";
import { AccordionBehaviour, AnchorBehaviour } from "./Tabs";

/** Keyset navigation: callers supply cursor URLs, never offset page numbers.
 * label overrides the range copy; aria-label names the navigation landmark. */
export interface PaginationProps extends ComponentProps<"nav"> {
  /** Previous cursor URL; absent or null disables the previous link. */
  prevHref?: string | null;
  /** Next cursor URL; absent or null disables the next link. */
  nextHref?: string | null;
  /** First displayed record position in the range label. */
  from: number;
  /** Last displayed record position in the range label. */
  to: number;
  /** Known total record count; omitted leaves the range without a total. */
  total?: number;
  /** Custom range content replacing the generated from, to and total text. */
  label?: ReactNode;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<NavigationMessages>;
}
/** Previous and next cursor links with a visible record range. */
export function Pagination({ prevHref, nextHref, from, to, total, label, words, className, "aria-label": ariaLabel, ...props }: PaginationProps) {
  const m = { ...NAVIGATION_MESSAGES, ...words };
  const locale = props.lang || HOUSE_LOCALE;
  return <nav {...props} className={cx("fx-pagination", className)} aria-label={ariaLabel ?? m.pagination}>
    <span className="fx-pagination-range">{label ?? m.range(from.toLocaleString(locale), to.toLocaleString(locale), total === undefined ? undefined : total.toLocaleString(locale))}</span>
    <div className="fx-pagination-actions">
      <a className="fx-btn fx-btn-sm" href={prevHref ?? undefined} role={!prevHref ? "link" : undefined} aria-disabled={!prevHref || undefined} tabIndex={!prevHref ? -1 : undefined} rel="prev"><Icon name="chevron-left" />{m.previous}</a>
      <a className="fx-btn fx-btn-sm" href={nextHref ?? undefined} role={!nextHref ? "link" : undefined} aria-disabled={!nextHref || undefined} tabIndex={!nextHref ? -1 : undefined} rel="next">{m.next}<Icon name="chevron-right" /></a>
    </div>
  </nav>;
}

export interface StepItem {
  /** Step name. */
  label: ReactNode;
  /** Optional explanation below the step name. */
  description?: ReactNode;
  /** Workflow state; only the first current item is marked current. */
  status: "done" | "current" | "upcoming" | "error";
  /** Navigation destination used only for a completed step. */
  href?: string;
  /** A glyph in the step's mark in place of its number (a signature for "Waiting for Marcus"); done and error keep theirs. */
  icon?: ReactNode
}
export interface StepsProps extends ComponentProps<"ol"> {
  /** Preferred layout direction; defaults to horizontal and stacks when constrained. */
  orientation?: "horizontal" | "vertical";
  /** Workflow steps in progression order. */
  items: readonly StepItem[];
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<NavigationMessages>;
}
/** Ordered workflow progress with links for completed steps and one current-step marker. */
export function Steps({ orientation = "horizontal", items, words, className, ...props }: StepsProps) {
  const m = { ...NAVIGATION_MESSAGES, ...words };
  const current = items.findIndex(item => item.status === "current");
  // The frame is the container a row of steps measures: too narrow for a row, it lays out as a list.
  return <div className="fx-steps-frame"><ol {...props} className={cx("fx-steps", className)} data-orientation={orientation}>
    {items.map((item, index) => {
      const status = item.status === "current" && index !== current ? "upcoming" : item.status;
      const body = <><span className="fx-step-mark" aria-hidden="true" data-icon={status !== "done" && status !== "error" && item.icon != null || undefined}>{status === "done" ? <Icon name="check" size={12} /> : status === "error" ? <Icon name="alert" size={12} /> : item.icon ?? index + 1}</span><span className="fx-step-copy"><span className="fx-step-label">{item.label}</span>{item.description && <span className="fx-step-description">{item.description}</span>}</span><span className="fx-navigation-sr">{status === "done" ? m.stepDone : status === "error" ? m.stepError : status === "upcoming" ? m.stepUpcoming : m.stepCurrent}</span></>;
      return <li key={index} className="fx-step" data-status={status} data-joined={status === "done" && items[index + 1]?.status === "done" || undefined} aria-current={index === current ? "step" : undefined}>
        {status === "done" && item.href ? <a className="fx-step-body" href={item.href}>{body}</a> : <div className="fx-step-body">{body}</div>}
      </li>;
    })}
  </ol></div>;
}

export interface AccordionItem {
  /** Stable key used in open-state values. */
  value: string;
  /** Visible disclosure heading. */
  title: ReactNode;
  /** Supporting content in the disclosure summary. */
  meta?: ReactNode;
  /** Body shown when the disclosure is open. */
  content: ReactNode
}
export interface AccordionProps extends Omit<ComponentProps<"div">, "defaultValue" | "onChange"> {
  /** Whether one or several disclosures may be open; defaults to single. */
  type?: "single" | "multiple";
  /** Disclosure sections in display order. */
  items: readonly AccordionItem[];
  /** Uses the flush accordion treatment when true. */
  flush?: boolean;
  /** Controlled open key or keys; single mode retains at most one valid key. */
  value?: string | readonly string[];
  /** Initial open key or keys when uncontrolled; defaults to none. */
  defaultValue?: string | readonly string[];
  /** Called with the array of open disclosure keys. */
  onValueChange?: (value: string[]) => void;
}
/** Native disclosure, promoted from Admin's Disclosure. Single groups use
 * details.name before hydration; the client island supports older browsers. */
export function Accordion({ type = "single", items, flush, value, defaultValue = [], onValueChange, id: suppliedId, className, ...props }: AccordionProps) {
  const generatedId = useId();
  const id = suppliedId ?? generatedId;
  const values = (input: string | readonly string[]) => (typeof input === "string" ? [input] : input).filter(key => items.some(item => item.value === key)).slice(0, type === "single" ? 1 : undefined);
  const open = values(value ?? defaultValue);
  return <div className="fx-accordion-frame"><div {...props} id={id} className={cx("fx-accordion", className)} data-flush={flush || undefined}>
    {items.map(item => <details className="fx-accordion-item" key={item.value} data-value={item.value} name={type === "single" ? `${id}-group` : undefined} open={open.includes(item.value)}>
      <summary className="fx-accordion-summary"><Icon name="chevron-right" className="fx-accordion-chevron" /><span className="fx-accordion-title">{item.title}</span>{item.meta !== undefined && <span className="fx-accordion-meta">{item.meta}</span>}</summary>
      <div className="fx-accordion-content">{item.content}</div>
    </details>)}
    <AccordionBehaviour id={id} type={type} value={value === undefined ? undefined : open} onValueChange={onValueChange} />
  </div></div>;
}

export interface AnchorItem {
  /** Target section element id, without the URL fragment prefix. */
  id: string;
  /** Visible contents-link text. */
  label: ReactNode;
  /** Heading depth used for indentation relative to the shallowest item; defaults to one. */
  level?: number
}
export interface AnchorNavProps extends ComponentProps<"nav"> {
  /** Section targets in document order. */
  items: readonly AnchorItem[];
  /** Sticky-header and scroll tracking offset in CSS pixels; defaults to 80. */
  offset?: number;
  /** Disable when a router already owns the URL fragment. */
  updateHistory?: boolean;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<NavigationMessages>;
}
/** In-page contents list that tracks the visible section and optionally updates the URL fragment. */
export function AnchorNav({ items, offset = 80, updateHistory = true, words, id: suppliedId, className, style, "aria-label": ariaLabel, ...props }: AnchorNavProps) {
  const label = ariaLabel ?? { ...NAVIGATION_MESSAGES, ...words }.onThisPage;
  const generatedId = useId();
  const id = suppliedId ?? generatedId;
  const minimum = Math.min(...items.map(item => item.level ?? 1));
  return <nav {...props} id={id} aria-label={label} className={cx("fx-anchor-nav", className)} style={{ "--fx-anchor-offset": `${offset}px`, ...style } as CSSProperties}>
    <div className="fx-anchor-title">{label}</div>
    <ol className="fx-anchor-list">{items.map((item, index) => <li key={item.id}><a className="fx-anchor-link" href={`#${encodeURIComponent(item.id)}`} data-anchor={item.id} aria-current={index === 0 ? "location" : undefined} style={{ "--fx-anchor-level": Math.max(0, (item.level ?? 1) - minimum) } as CSSProperties}>{item.label}</a></li>)}</ol>
    <AnchorBehaviour id={id} ids={items.map(item => item.id)} offset={offset} updateHistory={updateHistory} />
  </nav>;
}
