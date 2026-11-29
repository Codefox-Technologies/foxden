import { Children, cloneElement, isValidElement, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { clockTime } from "../../shared/src/format/index";
import { cx } from "./cx";
import { Icon } from "./icons";
import { CopyField } from "./copy";
import { Breadcrumbs, type BreadcrumbItem } from "./FrameBreadcrumbs";
import { SyncIcon } from "./SyncIcon";
import { NAVIGATION_MESSAGES, type NavigationMessages } from "./messages/navigation";
export { Breadcrumbs, type BreadcrumbItem, type BreadcrumbsProps } from "./FrameBreadcrumbs";

/** Page furniture over css/kit/frame.css. Static wrappers stay server-renderable;
 * only the breadcrumb overflow menu and the existing copy action need a client.
 * Slots accept the product's own actions, chips and people without new dialects.
 */
export interface TopBarProps extends ComponentProps<"header"> {
  /** Ancestor trail followed by the current page; also supplies the mobile back link. Omitted on a bar that is the
   * shell's own rather than a page's (a softphone's state above every page), which then draws its end alone. */
  crumbs?: readonly BreadcrumbItem[];
  /** Save or connection state beside the page trail. */
  sync?: ReactNode;
  /** Record status beside the sync state. */
  status?: ReactNode;
  /** Page actions at the trailing edge of the bar. */
  actions?: ReactNode;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<NavigationMessages>;
}
/** Responsive page bar with breadcrumbs, a mobile back link and trailing status and actions. */
export function TopBar({ crumbs, sync, status, actions, words, children, className, ...props }: TopBarProps) {
  const m = { ...NAVIGATION_MESSAGES, ...words };
  const parent = crumbs?.at(-2);
  const current = crumbs?.at(-1);
  return <header {...props} className={cx("fx-pagebar", className)}>
    {crumbs && <Breadcrumbs items={crumbs} className="fx-pagebar-desktop" />}
    {crumbs && <nav className="fx-pagebar-mobile" aria-label={m.page}>
      {parent?.href && <Link href={parent.href} className="fx-pagebar-back" aria-label={typeof parent.label === "string" ? m.backTo(parent.label) : m.backToParent}><Icon name="arrow-left" size={16} /></Link>}
      <span className="fx-pagebar-name" aria-current="page">{current?.label}</span>
    </nav>}
    {(sync != null || status != null || actions != null || children != null) && <div className="fx-pagebar-end">
      {(sync != null || status != null) && <div className="fx-pagebar-status">{sync}{status}</div>}
      {(actions != null || children != null) && <div className="fx-pagebar-actions">{actions}{children}</div>}
    </div>}
  </header>;
}

export interface SyncStateProps extends ComponentProps<"span"> {
  /** Save or connection state, used for the default text and icon. */
  tone: "saved" | "busy" | "live" | "error";
  /** Decorative replacement for the state icon or saving spinner. */
  icon?: ReactNode;
  /** Strings are already formatted; dates and timestamps use the shared clock. */
  at?: string | Date | number;
  /** IANA time zone for numeric or Date values; omission uses the runtime's local zone. */
  timeZone?: string;
  /** Optional recovery action beside the status text. */
  action?: ReactNode;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<NavigationMessages>;
}
/** Announces saving, saved, live or failed state with a matching mark and optional recovery action. */
export function SyncState({ tone, icon, at, timeZone, action, words, children, className, ...props }: SyncStateProps) {
  const m = { ...NAVIGATION_MESSAGES, ...words };
  const time = at == null ? "" : typeof at === "string" ? at : clockTime(at, { timeZone });
  const text = children ?? (tone === "saved" ? m.saved(time || undefined) : tone === "busy" ? m.saving : tone === "live" ? m.live : m.notSaved);
  return <span {...props} className={cx("fx-sync-state", className)} data-tone={tone} role="status">
    <SyncIcon tone={tone} draws={icon == null}>{icon ?? (tone === "busy" ? <span className="fx-kit-spinner" data-size="xs" /> : tone === "live" ? <span className="fx-sync-live" /> : <Icon name={tone === "saved" ? "check" : "alert"} size={14} />)}</SyncIcon>
    <span>{text}</span>{action && <span className="fx-sync-action">{action}</span>}
  </span>;
}

export interface HeadBandProps extends ComponentProps<"div"> {
  /** Page composition register; defaults to collection. */
  composition?: "overview" | "collection" | "record" | "workspace"
  /** The width the page's own body is centred at, when it is centred.
   *
   *  The band is full bleed: its wash has to reach both edges of the page, so
   *  it takes the page gutter on each side and has no column of its own. On a
   *  page whose body is centred in a maximum width, that leaves the band's
   *  title on one left edge and the content beneath it on another. Naming the
   *  width here pads the band so its *content* lines up with that column while
   *  its wash still runs edge to edge.
   *
   *  Pass the body's own `max-width`, gutters included. The band adds the page
   *  gutter itself, so the two land on the same edge. Products were each
   *  writing this `padding-inline: max(...)` rule into their own sheet. */
  maxWidth?: number | string
}
/** Wraps a page heading in the species wash for its page composition. */
export function HeadBand({ composition = "collection", maxWidth, className, style, ...props }: HeadBandProps) {
  const column = maxWidth == null ? undefined : typeof maxWidth === "number" ? `${maxWidth}px` : maxWidth;
  return <div {...props} className={cx("fx-head-band", "fx-frame-band", className)} data-composition={composition}
    style={column == null ? style : { paddingInline: `max(var(--fx-page-px), calc((100% - ${column}) / 2 + var(--fx-page-px)))`, ...style }} />;
}

export interface ScopeLineProps extends ComponentProps<"p"> {
  /** Decorative icon before the scope text. */
  icon?: ReactNode;
  /** Emphasised scope name, followed by children as supporting context. */
  scope: ReactNode
}
/** Shows the scope in bold with optional context and a decorative leading icon. */
export function ScopeLine({ icon, scope, children, className, ...props }: ScopeLineProps) {
  // Context that opens on punctuation (", Codefox Services pipeline") follows the scope with no space before it.
  const first = Children.toArray(children)[0];
  const joined = typeof first === "string" && /^[,.;:!?)]/.test(first);
  return <p {...props} className={cx("fx-scope-line", className)}>{icon && <span className="fx-scope-icon" aria-hidden="true">{icon}</span>}<span><strong>{scope}</strong>{children != null && <>{joined ? "" : " "}{children}</>}</span></p>;
}

export interface SectionHeadProps extends Omit<ComponentProps<"header">, "title"> {
  /** Section heading content. */
  title: ReactNode;
  /** Count displayed beside the heading. */
  count?: ReactNode;
  /** Supporting text beside the heading and count. */
  aside?: ReactNode;
  /** Controls at the trailing edge of the heading. */
  actions?: ReactNode;
  /** Heading level; defaults to h2. */
  as?: "h2" | "h3" | "h4";
  /** Adds the section rule when true. */
  ruled?: boolean;
}
/** A section heading with a count, supporting text and trailing actions. */
export function SectionHead({ title, count, aside, actions, as: Heading = "h2", ruled, children, className, ...props }: SectionHeadProps) {
  return <header {...props} className={cx("fx-section-head", className)} data-ruled={ruled || undefined}>
    <Heading className="fx-section-title">{title}</Heading>
    {count != null && <span className="fx-count fx-section-count">{count}</span>}
    {aside != null && <p className="fx-section-aside">{aside}</p>}
    {(actions != null || children != null) && <div className="fx-section-actions">{actions}{children}</div>}
  </header>;
}

export interface FactItem {
  /** Name of the fact in the definition term. */
  label: ReactNode;
  /** Fact value; null, undefined and an empty string display Not set. */
  value: ReactNode;
  /** Stable React key for this fact; defaults to its array index. */
  key?: string
}
export interface KeyFactItem extends FactItem {
  /** Supporting line below the value. */
  sub?: ReactNode;
  /** Destination that makes the value a link. */
  href?: string;
  /** Actionable urgency or attention marker for the value; omitted leaves it neutral. */
  tone?: "urgent" | "attention";
  /** Measures use the display face and tabular numerals; names use body type. */
  figure?: boolean;
  /** A value a person could type or dial (a phone number, a code) in the mono register; its sub line stays body type. */
  mono?: boolean;
}
export interface KeyFactsProps extends ComponentProps<"dl"> {
  /** Facts in display order. */
  items: readonly KeyFactItem[];
  /** Preferred column count, rounded down and clamped to at least one when supplied. */
  columns?: number;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<NavigationMessages>;
}
const factValue = (value: ReactNode, notSet: string) => value == null || value === "" ? <span className="fx-fact-empty">{notSet}</span> : value;
/** A band of labelled values with optional links, severity marks and supporting text. */
export function KeyFacts({ items, columns, words, className, style, ...props }: KeyFactsProps) {
  const m = { ...NAVIGATION_MESSAGES, ...words };
  return <dl {...props} className={cx("fx-key-facts", className)} style={{ ...style, ...(columns ? { "--fx-fact-columns": Math.max(1, Math.floor(columns)) } : {}) } as CSSProperties}>
    {items.map((item, i) => <div className="fx-key-fact" key={item.key ?? i} data-tone={item.tone} data-figure={item.figure || undefined} data-mono={item.mono || undefined}>
      <dt>{item.label}</dt><dd>
        <span className="fx-key-fact-value">{item.tone && <><Icon name={item.tone === "urgent" ? "alert" : "warning"} size={14} /><span className="fx-sr-only">{item.tone === "urgent" ? m.needsAction : m.needsAttention}</span></>}
          {item.href ? <Link href={item.href} className="fx-fact-link">{factValue(item.value, m.notSet)}<Icon name="arrow-up-right" size={14} /></Link> : factValue(item.value, m.notSet)}
        </span>{item.sub != null && <span className="fx-key-fact-sub">{item.sub}</span>}
      </dd>
    </div>)}
  </dl>;
}

export interface FactsProps extends ComponentProps<"dl"> {
  /** Facts in display order. */
  items: readonly FactItem[];
  /** Number of fact columns; defaults to one. */
  columns?: 1 | 2;
  /** This family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<NavigationMessages>;
}
/** A definition list of labelled values in one or two columns. */
export function Facts({ items, columns = 1, words, className, ...props }: FactsProps) {
  const notSet = words?.notSet ?? NAVIGATION_MESSAGES.notSet;
  return <dl {...props} className={cx("fx-facts", className)} data-columns={columns}>{items.map((item, i) => <div key={item.key ?? i} className="fx-fact"><dt>{item.label}</dt><dd>{factValue(item.value, notSet)}</dd></div>)}</dl>;
}

export interface SettingsGroupProps extends Omit<ComponentProps<"section">, "title"> {
  /** Optional heading above the settings. */
  title?: ReactNode;
  /** Supporting explanation beneath the group heading. */
  description?: ReactNode
}
/** Groups settings beneath an optional heading and explanation. */
export function SettingsGroup({ title, description, children, className, ...props }: SettingsGroupProps) {
  return <section {...props} className={cx("fx-settings-group", className)}>
    {(title != null || description != null) && <header className="fx-settings-head">{title != null && <h2 className="fx-settings-title">{title}</h2>}{description != null && <p className="fx-settings-hint">{description}</p>}</header>}
    {children}
  </section>;
}

type SettingsRowBase = {
  /** Setting name, associated with the control when it has an id. */
  label: ReactNode;
  /** Supporting explanation, linked to the control through aria-describedby. */
  hint?: ReactNode;
  /** Decorative mark before the setting label. */
  icon?: ReactNode;
  /** Setting emphasis; defaults to default, with danger for destructive settings. */
  tone?: "default" | "danger";
  /** Uses the compact row spacing when true. */
  dense?: boolean
};
export type SettingsRowProps = SettingsRowBase & (
  | (ComponentProps<"div"> & {
    /** Navigation destination for a link row; unavailable when the row contains a control. */
    href?: never;
    /** Setting control for a non-link row; its id links the label and hint. */
    control?: ReactNode
  })
  | (ComponentProps<"a"> & {
    /** Navigation destination for a link row; unavailable when the row contains a control. */
    href: string;
    /** Setting control for a non-link row; its id links the label and hint. */
    control?: never
  })
);
/**
 * A setting whose value the whole suite shares, shown read-only with where to change it. A product draws this instead of
 * a second editable copy when the suite's value is present, and keeps its own control when the product runs alone.
 * `href` is the page in Admin (built on the server from the suite origin helper; no href, no link).
 */
export function SuiteManagedRow({ label, value, href, where = "Admin", hint, className, ...props }: Omit<ComponentProps<"div">, "children" | "label"> & {
  /** Setting name, as the product's own editable row would have called it. */
  label: ReactNode;
  /** What it is set to, as plain text; a secret is never passed. */
  value?: ReactNode;
  /** The page in Admin that changes it; omitted, the row says where without linking. */
  href?: string | null;
  /** The product that owns the value; defaults to Admin. */
  where?: string;
  /** Replaces the default "Set for the whole suite in Admin." line. */
  hint?: ReactNode;
}) {
  return <SettingsRow {...props} className={cx("fx-settings-managed", className)} label={label} hint={hint ?? `Set for the whole suite in ${where}.`} data-managed="suite">
    {value != null && <span className="fx-settings-managed-value">{value}</span>}
    {href ? <a className="fx-link" href={href} target="_blank" rel="noreferrer">Change in {where}</a> : null}
  </SettingsRow>;
}

/** id belongs to the control. Link rows contain no control; children may supply a value. */
export function SettingsRow({ label, hint, icon, tone = "default", dense, className, ...rest }: SettingsRowProps) {
  const text = (id?: string) => <span className="fx-settings-text">{id ? <label className="fx-settings-label" htmlFor={id}>{label}</label> : <span className="fx-settings-label">{label}</span>}{hint != null && <span className="fx-settings-hint" id={id ? `${id}-hint` : undefined}>{hint}</span>}</span>;
  const leading = icon && <span className="fx-settings-icon" aria-hidden="true">{icon}</span>;
  const classes = cx("fx-settings-row", className);
  if (rest.href !== undefined) {
    const { children, control: _control, ...props } = rest;
    return <Link {...props} className={classes} data-tone={tone} data-compact={dense || undefined}>{leading}{text()}<span className="fx-settings-control">{children}<Icon name="arrow-up-right" size={16} /></span></Link>;
  }
  const { id, control, children, href: _href, ...props } = rest;
  const child = isValidElement<ComponentProps<"input">>(control) ? control : null;
  const controlId = child?.props.id ?? id;
  const content = child && controlId ? cloneElement(child, { id: controlId, "aria-describedby": [child.props["aria-describedby"], hint != null && `${controlId}-hint`].filter(Boolean).join(" ") || undefined }) : control;
  return <div {...props} className={classes} data-tone={tone} data-compact={dense || undefined}>{leading}{text(controlId)}{(content != null || children != null) && <div className="fx-settings-control">{content}{children}</div>}</div>;
}

export interface CopyRowProps extends Omit<ComponentProps<"div">, "children"> {
  /** Visible name and accessible label for the copyable value. */
  label: string;
  /** Text displayed and copied to the clipboard. */
  value: string;
  /** Supporting explanation above the copy field. */
  hint?: ReactNode
}
/** A labelled read-only value with a copy control and optional hint. */
export function CopyRow({ label, value, hint, className, ...props }: CopyRowProps) {
  return <div {...props} className={cx("fx-settings-copy", className)}><p className="fx-settings-label">{label}</p>{hint != null && <p className="fx-settings-hint">{hint}</p>}<CopyField label={label} value={value} /></div>;
}
