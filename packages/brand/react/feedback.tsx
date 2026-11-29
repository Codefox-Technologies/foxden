import Link from "next/link";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { Fox, type FoxGesture, type FoxMoment } from "./Fox";
import { emptyStateFox } from "./fox-moments";
import { cx } from "./cx";
import type { StatusTone } from "./vocabulary";
import { FEEDBACK_MESSAGES, type FeedbackMessages } from "./messages/feedback";

/**
 * Page head, empty state and stat tile, over `.fx-*` (ui.css) and hook-free so
 * server components render them. An empty state's hint says why it is empty:
 * "No results" cannot tell an empty page from a broken query.
 *
 * An empty state carries the fox for its moment (fox-moments.ts) without
 * being asked: asleep when there is nothing here yet, searching when a
 * filter matched nothing (`filtered`). Another moment is `moment`. The
 * precedence is `emptyStateFox` (fox-moments.ts).
 */

type IconType = ComponentType<{
  /** Classes supplied to style the empty-state icon. */
  className?: string;
  /** Hides the decorative icon from assistive technology. */
  "aria-hidden"?: boolean | "true";
}>;

/** Explains an empty surface with its fox moment, optional guidance and next action. */
export function EmptyState({
  icon: Icon,
  fox,
  moment,
  filtered = false,
  title,
  hint,
  children,
  action,
  bare = false,
  headingLevel = 2,
}: {
  /** Custom decorative icon replacing the default fox unless a fox is explicitly requested. */
  icon?: IconType;
  /**
   * A raw gesture, kept for call sites that predate `moment`; false for no fox.
   * @deprecated Pass `moment` for the fox, or `moment={false}` for none.
   */
  fox?: FoxGesture | false;
  /** The fox's moment when it is not `empty` or `noMatches`, e.g. `waiting`; false for no fox. */
  moment?: FoxMoment | false;
  /** Empty because a filter or a search matched nothing, not because there
   *  is nothing yet: the fox searches instead of sleeping. */
  filtered?: boolean;
  /** Optional heading explaining the empty state. */
  title?: string;
  /** Short supporting explanation shown as a paragraph. */
  hint?: ReactNode;
  /** A richer hint, e.g. a sentence with a link in it. */
  children?: ReactNode;
  /** Optional action that helps the viewer fill or leave the empty state. */
  action?: ReactNode;
  /** No dashed frame, for an empty state already inside a card. */
  bare?: boolean;
  /** Semantic level of the empty-state heading; defaults to 2. 1 where the empty state is the whole screen (a dead address). */
  headingLevel?: 1 | 2 | 3;
}) {
  const Heading = headingLevel === 3 ? "h3" : headingLevel === 1 ? "h1" : "h2";
  const gesture = emptyStateFox({ fox, moment, filtered, icon: !!Icon });
  return (
    <div className={bare ? "fx-empty fx-empty-bare" : "fx-empty"}>
      {gesture ? (
        // A gesture, not a moment: the deprecated `fox` still hands one through.
        <Fox action={gesture} className="fx-empty-fox" />
      ) : (
        Icon && <Icon aria-hidden="true" className="fx-empty-icon" />
      )}
      {title && <Heading className="fx-empty-title">{title}</Heading>}
      {hint && <p className="fx-empty-hint">{hint}</p>}
      {children && <div className="fx-empty-hint">{children}</div>}
      {action && <div className="fx-empty-action">{action}</div>}
    </div>
  );
}

/** Renders the page heading with optional navigation, state, metadata and actions. */
export function PageHeader({
  back,
  eyebrow,
  title,
  description,
  actions,
  children,
  state,
  meta,
  size,
  className,
  ...props
}: Omit<ComponentProps<"header">, "title"> & {
  /** Status content displayed beside the page title. */
  state?: ReactNode;
  /** Metadata items displayed below the page description. */
  meta?: readonly {
  /** Visible content of this metadata item. */
  label: ReactNode;
  /** Decorative icon before the metadata content. */
  icon?: ReactNode;
  /** Stable React key for this item; otherwise uses its array index. */
  key?: string;
}[];
  /** Heading register; overview enlarges the title and default uses the standard size. */
  size?: "default" | "overview";
  /** Optional back link displayed above the page title. */
  back?: {
  /** Destination of the back link. */
  href: string;
  /** Visible and accessible label of the back link. */
  label: string;
};
  /** Optional contextual line above the page title. */
  eyebrow?: ReactNode;
  /** Main page heading rendered as h1. */
  title: ReactNode;
  /** Supporting paragraph below the page title. */
  description?: ReactNode;
  /** Page-level actions displayed alongside the heading. */
  actions?: ReactNode;
  /** Additional content beneath the heading's text and metadata. */
  children?: ReactNode;
}) {
  return (
    <header {...props} className={cx("fx-page-head", size === "overview" && "fx-page-head-overview", state != null && "fx-page-head-with-state", className)}>
      <div className="fx-page-head-text">
        {back && (
          <Link href={back.href} className="fx-page-back fx-focusable">
            <span aria-hidden="true">←</span>
            {back.label}
          </Link>
        )}
        {eyebrow && <p className="fx-eyebrow fx-page-eyebrow">{eyebrow}</p>}
        {state != null ? <div className="fx-page-title-row"><h1 className="fx-page-title" title={typeof title === "string" ? title : undefined}>{title}</h1><span className="fx-page-title-state">{state}</span></div> : <h1 className="fx-page-title">{title}</h1>}
        {description && <p className="fx-page-desc">{description}</p>}
        {meta && meta.length > 0 && <div className="fx-page-meta">{meta.map((item, index) => <span key={item.key ?? index}>{item.icon && <span className="fx-page-meta-icon" aria-hidden="true">{item.icon}</span>}{item.label}</span>)}</div>}
        {children}
      </div>
      {actions && <div className="fx-page-actions">{actions}</div>}
    </header>
  );
}

export type StatTone = "neutral" | "accent" | Exclude<StatusTone, "info">;

// The stylesheet's class words, which kept the old spellings.
const STAT_CLASS: Partial<Record<StatTone, string>> = { success: "good", warning: "warn", danger: "bad" };

/** Displays a named figure with optional status, supporting detail and a destination link. */
export function StatTile({
  label,
  value,
  hint,
  tone: spelt = "neutral",
  href,
  words,
}: {
  /** Name explaining what the figure counts or measures. */
  label: string;
  /** Displayed figure, including any units or accompanying words. */
  value: ReactNode;
  /** Supporting detail, such as scope or freshness, below the figure. */
  hint?: ReactNode;
  /** Semantic figure tone; warning and danger add a spoken cue and glyph, and neutral is the default. */
  tone?: StatTone;
  /** Optional destination that makes the entire tile a link. */
  href?: string;
  /** The feedback family's words for the spoken warning and danger cues, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<FeedbackMessages>;
}) {
  const tone = STAT_CLASS[spelt] ?? spelt;
  const m = { ...FEEDBACK_MESSAGES, ...words };
  const cue = tone === "warn" || tone === "bad";
  const body = (
    <>
      <p className="fx-stat-label">{label}</p>
      <p className="fx-stat-value">
        {cue && (
          <span aria-hidden="true" className="fx-stat-glyph">
            {tone === "bad" ? "✕" : "▲"}
          </span>
        )}
        {value}
        {/* Not colour alone (WCAG 1.4.1): the glyph is aria-hidden, so say it. */}
        {cue && <span className="fx-sr-only">{` ${tone === "bad" ? m.statDanger : m.statWarning}`}</span>}
      </p>
      {hint && <p className="fx-stat-hint">{hint}</p>}
    </>
  );
  const className = `fx-card fx-stat fx-stat-${tone}`;
  return href ? (
    <Link href={href} className={className}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}
