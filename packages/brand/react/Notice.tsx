import { cloneElement, isValidElement, type ComponentProps, type ReactNode } from "react";
import { cx } from "./cx";
import { Button, IconButton, buttonClass } from "./controls";
import { Icon, type IconName } from "./icons";
import { Fox } from "./Fox";
import { MachineLine } from "./MachineLine";
import { HOUSE_LOCALE } from "./locale-defaults";
import { FEEDBACK_MESSAGES, type FeedbackMessages } from "./messages/feedback";
import { countText, progressState, meterState, noticeRole, type MeterOptions, type MeterZone, type NoticeLive } from "./progress";
import type { PersonHue } from "./person-hues";
import type { ControlSize } from "./vocabulary";

/** Feedback for the den library, over css/kit/feedback.css.
 * Hook-free and server-renderable. Products own dismissal, navigation and retry
 * state; callbacks work when composed by a client. Native props include refs.
 * Import Notice (capital N), not the existing page furniture in feedback.tsx.
 */
export type NoticeTone = "plain" | "info" | "success" | "warning" | "danger";
export type MeasureTone = "accent" | "success" | "warning" | "danger";
const NOTICE_ICONS: Record<NoticeTone, IconName> = { plain: "info", info: "info", success: "check-circle", warning: "warning", danger: "alert" };

export interface AlertProps extends Omit<ComponentProps<"div">, "title" | "role" | "aria-live"> {
  /** Notice severity; defaults to plain for Alert and info for Banner. */
  tone?: NoticeTone;
  /** Optional notice heading before the body. */
  title?: ReactNode;
  /** Decorative replacement for the tone icon; null suppresses the icon. */
  icon?: ReactNode;
  /** Notice-related controls or links. */
  action?: ReactNode;
  /** Called when the dismiss control is activated; omission hides that control. */
  onDismiss?: () => void;
  /** Accessible name for the dismiss control; defaults to Dismiss. */
  dismissLabel?: string;
  /** Alert size register; defaults to default. */
  size?: ControlSize;
  /** Danger is not automatically urgent. Use assertive for an urgent refusal. */
  live?: NoticeLive;
  /** The feedback family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<FeedbackMessages>;
  /** `note`: a standing notice that is not a status or an alert (a screen that keeps exactly one `role="status"`). It is
   * still a polite live region unless `live="off"` (inside a region that already announces). Omitted, the role follows `live`. */
  role?: "note";
}

// A status or an alert is already live; a note is live only as asked (polite by default, none with `live="off"`).
const noteLive = (role: "note" | undefined, live: NoticeLive) => role ? (live === "off" ? undefined : live) : live === "off" ? "off" : undefined;

/** Inline feedback, including a form result ActionForm can focus. */
export function Alert({ tone = "plain", title, icon, action, onDismiss, dismissLabel, size = "default", live = "polite", words, className, children, tabIndex = -1, role, ...props }: AlertProps) {
  return <div {...props} className={cx("fx-alert", className)} data-tone={tone} data-size={size} role={role ?? noticeRole(live)} aria-live={noteLive(role, live)} tabIndex={tabIndex}>
    <span className="fx-notice-icon" aria-hidden="true">{icon === undefined ? <Icon name={NOTICE_ICONS[tone]} /> : icon}</span>
    <div className="fx-alert-content">
      {title != null && <div className="fx-notice-title">{title}</div>}
      {children != null && <div className="fx-notice-body">{children}</div>}
      {action != null && <div className="fx-notice-actions">{action}</div>}
    </div>
    {onDismiss && <IconButton className="fx-notice-dismiss" aria-label={dismissLabel ?? words?.dismiss ?? FEEDBACK_MESSAGES.dismiss} type="button" onClick={onDismiss}><Icon name="x" /></IconButton>}
  </div>;
}

export type BannerProps = Omit<AlertProps, "size">;
/** An instance-wide notice. Dismissal and any persistence belong to the caller. */
export function Banner({ tone = "info", title, icon, action, onDismiss, dismissLabel, live = "polite", words, className, children, tabIndex = -1, role, ...props }: BannerProps) {
  return <div {...props} className={cx("fx-banner", className)} data-tone={tone} role={role ?? noticeRole(live)} aria-live={noteLive(role, live)} tabIndex={tabIndex}>
    <span className="fx-notice-icon" aria-hidden="true">{icon === undefined ? <Icon name={NOTICE_ICONS[tone]} /> : icon}</span>
    <div className="fx-banner-content fx-notice-body">{title != null && <strong className="fx-notice-title">{title} </strong>}{children}</div>
    {action != null && <div className="fx-notice-actions">{action}</div>}
    {onDismiss && <IconButton className="fx-notice-dismiss" aria-label={dismissLabel ?? words?.dismiss ?? FEEDBACK_MESSAGES.dismiss} type="button" onClick={onDismiss}><Icon name="x" /></IconButton>}
  </div>;
}

export interface InsightFact {
  /** Decorative icon before the fact label. */
  icon?: ReactNode;
  /** Fact value displayed in the insight heading. */
  value: ReactNode;
  /** Name of the fact. */
  label: ReactNode
}
export interface InsightProps extends Omit<ComponentProps<"div">, "title"> {
  /** Block or inline insight layout; defaults to block. */
  variant?: "block" | "inline";
  /** Optional heading for the machine conclusion. */
  title?: ReactNode;
  /** Decorative icon beside the title. */
  icon?: ReactNode;
  /** Facts displayed beside the title; defaults to an empty list. */
  facts?: readonly InsightFact[];
  /** Machine-written content must say who wrote it, from what and when. */
  provenance: NonNullable<ReactNode>;
  /** Action offered in response to the insight. */
  action?: ReactNode;
}

/** A machine conclusion has no special colour. Its source is always visible. */
export function Insight({ variant = "block", title, icon, facts = [], provenance, action, className, children, ...props }: InsightProps) {
  const source = variant === "inline" && isValidElement<ComponentProps<typeof MachineLine>>(provenance) && provenance.type === MachineLine
    ? cloneElement(provenance, { compact: true }) : provenance;
  // The frame is the container the insight measures; a box cannot query its own width.
  return <div className="fx-insight-frame"><div {...props} className={cx("fx-insight", className)} data-variant={variant}>
    {(title != null || facts.length > 0) && <div className="fx-insight-head">
      {title != null && <h3 className="fx-insight-title">{icon != null && <span className="fx-insight-icon" aria-hidden="true">{icon}</span>}{title}</h3>}
      {facts.length > 0 && <dl className="fx-insight-facts">{facts.map((fact, index) => <div className="fx-insight-fact" key={index}>
        <dt>{fact.icon != null && <span className="fx-insight-icon" aria-hidden="true">{fact.icon}</span>}{fact.label}</dt><dd>{fact.value}</dd>
      </div>)}</dl>}
    </div>}
    {children != null && <div className="fx-insight-body">{children}</div>}
    <div className="fx-insight-source">{source}</div>
    {action != null && <div className="fx-insight-action">{action}</div>}
  </div></div>;
}

export interface ProgressProps extends Omit<ComponentProps<"div">, "children"> {
  /** Completed amount in the same units as max; defaults to zero. */
  value?: number;
  /** Total amount of work; defaults to 100. */
  max?: number;
  /** Visible measure name and default accessible name. */
  label: string;
  /** Shows the formatted amount beside the label; defaults to false. */
  showValue?: boolean;
  /** Progress fill meaning; defaults to accent. */
  tone?: MeasureTone;
  /** Track size register; defaults to default. */
  size?: "default" | "sm";
  /** Marks the total work as unknown and omits aria-valuenow; defaults to false. */
  indeterminate?: boolean;
  /** Translatable readout when the amount of work is not yet known. */
  pendingLabel?: string;
  /** The feedback family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. Amounts are written in the lang attribute's locale, else en-GB. */
  words?: Partial<FeedbackMessages>;
}

/** A task's progress. Unknown work has no aria-valuenow and no pretend percent. */
export function Progress({ value = 0, max = 100, label, showValue = false, tone = "accent", size = "default", indeterminate = false, pendingLabel, words, className, style, "aria-valuetext": valueText, "aria-label": ariaLabel, ...props }: ProgressProps) {
  const m = { ...FEEDBACK_MESSAGES, ...words };
  const scale = progressState(value, max, indeterminate, pendingLabel ?? m.inProgress, props.lang || HOUSE_LOCALE, m);
  const text = valueText ?? scale.text;
  return <div {...props} className={cx("fx-progress", className)} data-tone={tone} data-size={size} data-indeterminate={scale.indeterminate || undefined} style={style} role="progressbar" aria-label={ariaLabel ?? label} aria-valuemin={0} aria-valuemax={scale.indeterminate ? undefined : scale.max} aria-valuenow={scale.indeterminate ? undefined : scale.value} aria-valuetext={text}>
    <div className="fx-measure-label"><span>{label}</span>{showValue && <span className="fx-measure-value">{text}</span>}</div>
    <div className="fx-progress-track"><span className="fx-progress-fill" style={scale.indeterminate ? undefined : { width: `${scale.percent}%` }} /></div>
  </div>;
}

export interface ProgressRingProps extends Omit<ComponentProps<"div">, "children"> {
  /** Completed amount in the same units as max. */
  value: number;
  /** Total amount of work; defaults to 100. */
  max?: number;
  /** Ring diameter register: sm is 28px, default is 56px and lg is 88px. */
  size?: "sm" | "default" | "lg";
  /** Visible measure name and default accessible name. */
  label: string;
  /** The feedback family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. Amounts are written in the lang attribute's locale, else en-GB. */
  words?: Partial<FeedbackMessages>;
  /** What the centre prints instead of the percent, such as a countdown's "0:18" (the ring then drains as `value` falls).
   * Not printed on the small ring, which has no room. Give `aria-valuetext` the same words. A ring with a readout or a
   * hand is a count its caller steps, so its fill moves in steps and never eases. */
  readout?: ReactNode;
  /** A seconds hand: a dot inside the ring at this share of a turn (0 at the top, clockwise). It moves only when the
   * caller renders, such as once a second from its own clock, so nothing animates for the length of a long count. */
  hand?: number;
}

/** The small ring leaves its value to the accessible name; larger rings print it. */
export function ProgressRing({ value, max = 100, size = "default", label, words, readout, hand, className, "aria-label": ariaLabel, "aria-valuetext": valueText, ...props }: ProgressRingProps) {
  const m = { ...FEEDBACK_MESSAGES, ...words };
  const scale = progressState(value, max, false, m.inProgress, props.lang || HOUSE_LOCALE, m);
  const geometry = { sm: { diameter: 28, stroke: 2 }, default: { diameter: 56, stroke: 3 }, lg: { diameter: 88, stroke: 4 } }[size];
  const { diameter, stroke } = geometry;
  const radius = (diameter - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  return <div {...props} className={cx("fx-progress-ring", className)} data-size={size} data-indeterminate={scale.indeterminate || undefined} data-steps={readout != null || hand !== undefined || undefined} role="progressbar" aria-label={ariaLabel ?? label} aria-valuemin={0} aria-valuemax={scale.indeterminate ? undefined : scale.max} aria-valuenow={scale.indeterminate ? undefined : scale.value} aria-valuetext={valueText ?? scale.text}>
    <div className="fx-ring-dial" style={{ width: diameter, height: diameter }}>
      <svg width={diameter} height={diameter} viewBox={`0 0 ${diameter} ${diameter}`} aria-hidden="true" focusable="false">
        <circle className="fx-ring-track" cx={diameter / 2} cy={diameter / 2} r={radius} strokeWidth={stroke} />
        <circle className="fx-ring-fill" cx={diameter / 2} cy={diameter / 2} r={radius} strokeWidth={stroke} strokeDasharray={circumference} strokeDashoffset={circumference * (1 - (scale.indeterminate ? 0.25 : scale.percent / 100))} transform={`rotate(-90 ${diameter / 2} ${diameter / 2})`} />
      </svg>
      {hand !== undefined && <span className="fx-ring-hand" aria-hidden="true" style={{ transform: `rotate(${Math.round(((hand % 1) + 1) % 1 * 360)}deg)` }} />}
      {!scale.indeterminate && size !== "sm" && <span className="fx-ring-value" aria-hidden="true">{readout ?? <>{Math.round(scale.percent)}<span>%</span></>}</span>}
    </div>
    <span className="fx-ring-label">{label}{scale.indeterminate && <span className="fx-ring-pending">{valueText ?? scale.text}</span>}</span>
  </div>;
}

export interface CountProps extends Omit<ComponentProps<"span">, "children"> {
  /** Count to display, normalised to a non-negative whole number. */
  value: number;
  /** Optional visible cap; larger counts display the cap followed by +. */
  max?: number;
  /** Count emphasis; defaults to plain. */
  tone?: "plain" | "urgent";
}
/** One count treatment for feedback, toolbar bands and tabs. */
export function Count({ value, max, tone = "plain", className, ...props }: CountProps) {
  return <span {...props} className={cx("fx-count", className)} data-tone={tone}>{countText(value, max, props.lang || HOUSE_LOCALE)}</span>;
}

export interface BadgeProps extends ComponentProps<"span"> {
  /** Count displayed in the marker; defaults to zero. */
  value?: number;
  /** Optional visible count cap; larger values display the cap followed by +. */
  max?: number;
  /** Marker emphasis; defaults to urgent. */
  tone?: "plain" | "urgent";
  /** Shows a dot instead of a numeric count; defaults to false. */
  dot?: boolean;
  /** The complete meaning, even when the visible count is capped: "120 unread". */
  label: string;
}
/** The marker is named separately, leaving the wrapped button's name intact. */
export function Badge({ value = 0, max, tone = "urgent", dot = false, label, children, className, ...props }: BadgeProps) {
  return <span {...props} className={cx("fx-badge", className)}>
    {children}
    <span className="fx-badge-mark" data-tone={tone} data-dot={dot || undefined} role="img" aria-label={label}>
      {!dot && <Count value={value} max={max} tone={tone} lang={props.lang} aria-hidden="true" />}
    </span>
  </span>;
}

export interface MeterProps extends Omit<ComponentProps<"div">, "children">, MeterOptions {
  /** Visible measure name and default accessible name. */
  label: string;
  /** Omit for native meter zones; accent is for a single quantity without a judgement. */
  tone?: MeasureTone;
  /** A person's hue, for a quantity that belongs to one person, such as a speaker's talk time. The fill wears their colour, never a status, and no zone is spoken, as with the accent tone, which it replaces. */
  hue?: PersonHue;
  /** Hides the separate label and value row for an inline track; defaults to false. */
  inline?: boolean;
  /** The feedback family's words for the spoken value and its zone, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<FeedbackMessages>;
}
/**
 * A quantity against a scale, with an optional middle range and target tick.
 * @property value - Measured quantity in the same scale units as min and max; clamped to that range.
 * @property min - Inclusive lower scale bound; defaults to 0.
 * @property max - Inclusive upper scale bound; defaults to 100.
 * @property low - Upper edge of the low region in scale units; defaults to min.
 * @property high - Lower edge of the high region in scale units; defaults to max.
 * @property optimum - Preferred reading in scale units, used to choose the region tone; defaults to the scale midpoint.
 */
export function Meter({ value, min, max, low, high, optimum, range, tick, tone: givenTone, hue, inline = false, label, words, className, "aria-label": ariaLabel, "aria-valuetext": valueText, ...props }: MeterProps) {
  const m = { ...FEEDBACK_MESSAGES, ...words };
  const tone = hue ? "accent" : givenTone;
  const scale = meterState({ value, min, max, low, high, optimum, range, tick });
  const resolvedTone = tone ?? { calm: "success", attention: "warning", urgent: "danger" }[scale.zone];
  const zone = tone === "accent" ? undefined : tone ? { success: "calm", warning: "attention", danger: "urgent" }[tone] : scale.zone;
  const text = valueText ?? m.meterValue(scale.value, scale.max, zone && m.zones[zone as MeterZone]);
  return <div {...props} className={cx("fx-meter", className)} data-inline={inline || undefined} data-tone={resolvedTone} data-zone={zone} data-hue={hue} role="meter" aria-label={ariaLabel ?? label} aria-valuemin={scale.min} aria-valuemax={scale.max} aria-valuenow={scale.value} aria-valuetext={text}>
    {!inline && <div className="fx-measure-label"><span>{label}</span><span className="fx-measure-value">{valueText ?? scale.value}</span></div>}
    <div className="fx-meter-track">
      {scale.rangeStart !== undefined && scale.rangeEnd !== undefined && <span className="fx-meter-range" style={{ insetInlineStart: `${scale.rangeStart}%`, width: `${scale.rangeEnd - scale.rangeStart}%` }} />}
      <span className="fx-meter-fill" style={{ width: `${scale.percent}%` }} />
      {scale.tickPercent !== undefined && <span className="fx-meter-tick" style={{ insetInlineStart: `${scale.tickPercent}%` }} />}
    </div>
  </div>;
}

export type RouteLink = {
  /** Document URL for an exit from the route state. */
  href: string;
  /** Visible text of the exit link. */
  label: string
};
export interface RouteStateProps extends Omit<ComponentProps<"div">, "title"> {
  /** Fallback page heading, displayed when no head is supplied. */
  title: string;
  /** Explanation beneath the fox and heading. */
  hint: string;
  /** Existing page header, replacing the fallback heading when supplied. */
  head?: ReactNode;
  /** Additional action beside retry or exit links. */
  action?: ReactNode;
  /** Document-navigation exits displayed after the main action. */
  links?: readonly RouteLink[];
}
export interface RouteErrorProps extends RouteStateProps {
  /** Safe error metadata; only its support digest is displayed. */
  error?: {
    /** Safe support reference displayed without exposing the error message. */
    digest?: string
  };
  /** Retries the route through the owning error boundary. */
  reset: () => void;
  /** Retry button text; defaults to Try again. */
  retryLabel?: string;
  /** Label before the safe support digest; defaults to Support reference. */
  digestLabel?: string;
  /** The feedback family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<FeedbackMessages>;
}

/** Promoted from Fennec: preserve the page header and show only the safe digest.
 * Error exits are document links so a same-path URL also clears the boundary.
 * Logging and stale-build recovery remain the product's responsibility.
 */
export function RouteError({ title, hint, head, error, reset, retryLabel, digestLabel, words, links = [], action, children, className, ...props }: RouteErrorProps) {
  const m = { ...FEEDBACK_MESSAGES, ...words };
  return <div {...props} className={cx("fx-route-state", className)}>
    {head}
    <div className="fx-route-body">
      <Fox moment="error" size={140} initiallyVisible className="fx-route-fox" />
      {head == null && <h1 className="fx-route-title">{title}</h1>}
      <p className="fx-route-hint">{hint}</p>
      {error?.digest && <p className="fx-route-digest">{digestLabel ?? m.supportReference}: <code>{error.digest}</code></p>}
      <div className="fx-route-actions"><Button type="button" variant="primary" onClick={reset}>{retryLabel ?? m.tryAgain}</Button>{action}{links.map(link => <a className="fx-link" key={link.href} href={link.href}>{link.label}</a>)}</div>
      {children}
    </div>
  </div>;
}

export interface NotFoundProps extends RouteStateProps {
  /** At least one exit; the first is primary when no custom action is supplied. */
  links: readonly [RouteLink, ...RouteLink[]]
}
/** Missing-page state with the fox, an explanation and at least one usable exit. */
export function NotFound({ title, hint, head, links, action, children, className, ...props }: NotFoundProps) {
  return <div {...props} className={cx("fx-route-state", className)}>
    {head}
    <div className="fx-route-body">
      <Fox moment="notFound" size={140} initiallyVisible className="fx-route-fox" />
      {head == null && <h1 className="fx-route-title">{title}</h1>}
      <p className="fx-route-hint">{hint}</p>
      <div className="fx-route-actions">{action}{links.map((link, index) => <a className={!action && index === 0 ? buttonClass({ variant: "primary" }) : "fx-link"} key={link.href} href={link.href}>{link.label}</a>)}</div>
      {children}
    </div>
  </div>;
}

export interface NoAccessProps extends Omit<RouteStateProps, "hint" | "links"> {
  /** Why this viewer cannot open it and who can, e.g. the admins to ask; may hold links. */
  hint: ReactNode;
  /** At least one way back; the first is primary when no custom action is supplied. */
  links: readonly [RouteLink, ...RouteLink[]]
}
/** A page that exists but is not this viewer's to open: a lock, not the fox, since nothing is missing or broken
 * (fox-moments.ts). Says who it is for, who can help, and gives a way back. The product decides who is refused. */
export function NoAccess({ title, hint, head, links, action, children, className, ...props }: NoAccessProps) {
  return <div {...props} className={cx("fx-route-state", className)} data-state="no-access">
    {head}
    <div className="fx-route-body">
      <span className="fx-route-mark" aria-hidden="true"><Icon name="lock" size={28} /></span>
      {head == null && <h1 className="fx-route-title">{title}</h1>}
      <div className="fx-route-hint">{hint}</div>
      <div className="fx-route-actions">{action}{links.map((link, index) => <a className={!action && index === 0 ? buttonClass({ variant: "primary" }) : "fx-link"} key={link.href} href={link.href}>{link.label}</a>)}</div>
      {children}
    </div>
  </div>;
}

export interface ReadOnlyNoteProps extends Omit<AlertProps, "tone" | "icon" | "role" | "live" | "onDismiss" | "dismissLabel"> {}
/** A surface the viewer can see and not change (H9): a lock, "Read only" unless titled otherwise, then one line on why
 * and who can change it, with a link in `action` when the viewer can go there. A standing note, never announced. */
export function ReadOnlyNote({ title = "Read only", size = "sm", ...props }: ReadOnlyNoteProps) {
  return <Alert {...props} tone="plain" size={size} role="note" live="off" title={title} icon={<Icon name="lock" />} data-readonly="" />;
}

export interface NavProgressProps extends Omit<ComponentProps<"div">, "children"> {
  /** The router owns start, completion and cancellation. No framework dependency. */
  active: boolean;
  /** Accessible loading description; defaults to Loading page. */
  label?: string;
  /** The feedback family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<FeedbackMessages>;
}
/** Indeterminate route-loading band displayed only while the router reports active work. */
export function NavProgress({ active, label: suppliedLabel, words, className, ...props }: NavProgressProps) {
  if (!active) return null;
  const label = suppliedLabel ?? words?.loadingPage ?? FEEDBACK_MESSAGES.loadingPage;
  return <div {...props} className={cx("fx-nav-progress", className)} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={undefined} aria-valuetext={props["aria-valuetext"] ?? label}><span className="fx-nav-progress-band" /></div>;
}
