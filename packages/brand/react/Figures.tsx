import Link from "next/link";
import { Children, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icons";
import { figureClass, type FigureTone } from "./den-v9";
import { FEEDBACK_MESSAGES, type FeedbackMessages } from "./messages/feedback";

/**
 * The figures band and tiles of den canon v9 (7.1, 7.2), over
 * `css/kit.css`. They follow the current chassis, with or without v9.
 *
 * One primitive, `Figure`, in two containers: `FiguresBand` is a
 * collection's strip of up to four cells (22px figures); `Tiles` is an
 * overview's lead box and up to three tiles (40px and 28px), each a link to
 * its working surface filtered to it. A figure says what it counts: the Sora
 * numeral and its words on one baseline ("2 documents").
 *
 * A figure that names a status the list can filter by is a button that
 * applies that filter (`onPress`, `pressed`): one filter, two ways in. It
 * shows pressed while the filter holds, however it was set, and pressing it
 * again clears it; `pressFigure` / `figurePressed` (den-v9.ts) do that over
 * `FilterMenu`'s values. Server lists pass `filterHref` from `figureHref`,
 * with the same `pressed` state exposed as aria-current on the link.
 * Every other figure is plain; no figure links
 * anywhere but its own list.
 *
 * Hook-free with no "use client", so a server component renders a plain or
 * link figure; a filter figure takes a handler, so it lives in a client one.
 */

export type { FigureTone } from "./den-v9";

/** A collection's strip: at most four cells, the working surface owns the fold.
 *
 *  Native props pass through to the group, as the library's contract asks: a
 *  host needs `data-*` on the band itself (a stale-data mark, a test hook), and
 *  these two silently swallowed them — TypeScript does not flag a hyphenated
 *  prop, so the attribute simply never reached the DOM and the host had to
 *  smuggle its state in through `className`. */
export function FiguresBand({ label, className, children, action, pairs, style, ...props }: Omit<ComponentProps<"div">, "children"> & {
  /** Accessible name describing what this group of figures counts. */
  label: string;
  /** Keeps two figures a row down to a phone's width (about 300px) rather than one, so four are a 2 by 2 square. */
  pairs?: boolean;
  /** Additional CSS classes joined to the component classes. */
  className?: string;
  /** Figure cells in display order. */
  children: ReactNode;
  /** Action placed at the trailing end of the figures band. */
  action?: ReactNode;
}) {
  const band = (
    <div role="group" aria-label={label} {...props} data-pairs={pairs || undefined} className={cx("fx-figures", action != null && "fx-figures-with-action", className)} style={action != null ? { "--fx-figures-count": Math.max(1, Children.count(children)), ...style } as CSSProperties : style}>
      {children}
      {action != null && <div className="fx-figures-action">{action}</div>}
    </div>
  );
  return action != null ? <div className="fx-figures-frame">{band}</div> : band;
}

/** An overview's summary: one `lead` figure and up to three tiles. */
export function Tiles({ label, className, children, layout, pairs, style, ...props }: Omit<ComponentProps<"div">, "children"> & {
  /** Accessible name describing this summary group. */
  label: string;
  /** Keeps two tiles a row down to a phone's width (about 300px) rather than one, so a lead and three are a 2 by 2 square. */
  pairs?: boolean;
  /** Additional CSS classes joined to the component classes. */
  className?: string;
  /** Figure tiles in display order. */
  children: ReactNode;
  /** Hero keeps up to five metrics in one row on a wide frame, with the lead twice as wide. */
  layout?: "hero";
}) {
  // Tiles actually drawn: Children.count counts a null child (a lead tile a page leaves out), which left an empty
  // column in the hero grid (Pampas' summary without an NPS question). toArray drops empty nodes.
  const drawn = Children.toArray(children).length;
  const tiles = (
    <div role="group" aria-label={label} {...props} data-pairs={pairs || undefined} className={cx("fx-tiles", layout === "hero" && "fx-tiles-hero", className)} style={layout === "hero" ? { "--fx-tiles-count": Math.max(1, drawn), "--fx-tiles-rest": Math.max(1, drawn - 1), ...style } as CSSProperties : style}>
      {children}
    </div>
  );
  return layout === "hero" ? <div className="fx-tiles-frame">{tiles}</div> : tiles;
}

export type FigurePart = {
  /** Displayed amount for this fact. */
  value: ReactNode;
  /** Unit words displayed beside this amount. */
  unit?: ReactNode;
  /** Severity of this fact; omitted for ordinary ink. */
  tone?: "attention" | "urgent";
};

/** Displays a named amount as a plain, linked or filterable figure with semantic state treatment. */
export function Figure({
  name,
  value,
  unit,
  parts,
  detail,
  children,
  foot,
  tone = "plain",
  lead = false,
  act = false,
  pressed,
  onPress,
  href,
  filterHref,
  icon,
  className,
  size,
  words,
}: {
  /** What the figure counts, sentence case ("Out for signature"). */
  name: ReactNode;
  /** Displayed amount; ignored when parts supplies individual facts. */
  value?: ReactNode;
  /** The words for what it counts, on the numeral's baseline ("documents"). */
  unit?: ReactNode;
  /** Two facts, each in its own tone ("2 past close", "2 gone cold"), instead of `value`. */
  parts?: readonly FigurePart[];
  /** Supporting explanation immediately below the amount. */
  detail?: ReactNode;
  /** A small chart or meter. Keep it non-interactive in a filter or linked tile. */
  children?: ReactNode;
  /** Footnote displayed after any chart or meter. */
  foot?: ReactNode;
  /** Meaning of the figure, controlling its state treatment; defaults to "plain". */
  tone?: FigureTone;
  /** An overview's lead box (40px figure). */
  lead?: boolean;
  /** An attention tile beside its action: washed, not only edged. */
  act?: boolean;
  /** A filter figure: drawn as a button, pressed while its filter holds. */
  pressed?: boolean;
  /** Toggles the figure filter; provide pressed to reflect the active state. */
  onPress?: () => void;
  /** A tile that links to its working surface, filtered to it. */
  href?: string;
  /** Server list filter, toggled with figureHref. pressed maps to aria-current. */
  filterHref?: string;
  /** Replaces the tone's glyph. */
  icon?: ReactNode;
  /** Additional CSS classes joined to the component classes. */
  className?: string;
  /** Row uses a 28px value without tile padding, for a list item's trailing figure. */
  size?: "row";
  /** The feedback family's words for the spoken tone, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<FeedbackMessages>;
}) {
  const filter = !!onPress || filterHref !== undefined;
  const glyph = tone === "plain" ? (icon ?? null) : (icon ?? (tone === "attention" ? <Icon name="clock" size={15} /> : <Icon name="alert" size={15} />));
  const body = (
    <>
      <span className="fx-figure-name">
        {name}
        {glyph}
        {/* Not colour alone (WCAG 1.4.1): the edge and the glyph say nothing aloud. */}
        {tone !== "plain" && <span className="fx-sr-only">{`, ${(words?.figureTones ?? FEEDBACK_MESSAGES.figureTones)[tone]}`}</span>}
        {filter && (
          <span className="fx-figure-cue" aria-hidden="true">
            <Icon name="funnel" size={14} />
          </span>
        )}
        {href && !filter && <Icon name="chevron-right" className="fx-figure-go" />}
      </span>
      <span className="fx-figure-value">
        {parts
          ? parts.map((part, i) => (
              <span key={i} className={cx("fx-figure-part", part.tone && `fx-figure-part-${part.tone}`)}>
                {part.value}
                {part.unit != null && <span className="fx-figure-unit">{part.unit}</span>}
              </span>
            ))
          : (
              <>
                {value}
                {unit != null && <span className="fx-figure-unit">{unit}</span>}
              </>
            )}
      </span>
      {detail != null && <span className="fx-figure-detail">{detail}</span>}
      {children != null && <div className="fx-figure-content">{children}</div>}
      {foot != null && <div className="fx-figure-foot">{foot}</div>}
    </>
  );
  const classes = cx(figureClass({ tone, lead, act }), size === "row" && "fx-figure-row", className);
  if (filterHref !== undefined)
    return <Link href={filterHref} data-filter="true" className={classes} aria-current={pressed ? "true" : undefined}>{body}</Link>;
  if (onPress)
    return (
      <button type="button" className={classes} aria-pressed={!!pressed} onClick={onPress}>
        {body}
      </button>
    );
  if (href)
    return (
      <Link href={href} className={classes}>
        {body}
      </Link>
    );
  return <div className={classes}>{body}</div>;
}
