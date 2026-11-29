import type { ComponentProps, CSSProperties, ReactNode, Ref } from "react";
import type { PersonHue } from "./person-hues";
import type { TagHue } from "./urgency";
import { cx } from "./cx";
import { HOUSE_LOCALE } from "./locale-defaults";
import { SettledTimeAxis } from "./TimeAxisSettled";
import { axisFraction, axisPercent, axisTicks, settleLabels, axisZones, labelFlips, nowTagAlign, waitGauge, type AxisSpan, type AxisTick, type SettledLabel } from "./time-axis";

/**
 * "Now" and the time axis (den canon v9, 7.7): the primitives every product
 * instrument is built on (Fennec's close-date runway, Corsac's audit column,
 * Culpeo's reply clock and wait gauges, Arctic's commitments runway, Cape's
 * call lanes).
 *
 * Ink, and only ink, means now: a 1px hairline with an ink tag at its head,
 * across a list as a rule (`NowRule`), down a plot as a line (`NowLine`), or
 * as the tick at a gauge's fill (`WaitGauge`). It never moves. On a
 * `TimeAxis` the past is the panel, "soon" a topaz band along the axis, a
 * plain marker the accent's square (its area may carry a value), an open
 * square "before" a date.
 *
 * Nothing here reads the clock: a product passes `now`, so a server render
 * and its hydration agree, and a test can pin it. The geometry is
 * `time-axis.ts`. Measurement runs only for the optional settled layout.
 */

export function NowTag({ children, className, ...props }: ComponentProps<"span">) {
  return <span {...props} className={cx("fx-now-tag", className)}>{children}</span>;
}

/** Across a list: the tag, an optional line of context, then the hairline to the end. */
export function NowRule({ label, children, className, ...props }: ComponentProps<"div"> & {
  /** Words in the now tag at the start of the horizontal rule. */
  label: ReactNode
}) {
  return (
    <div {...props} className={cx("fx-now-rule", className)}>
      <NowTag>{label}</NowTag>
      {children != null && <span>{children}</span>}
    </div>
  );
}

/** Down a plot: the hairline at `left` (a CSS length), its tag at the head. */
export function NowLine({ left, label, align = "middle", style, className, ...props }: ComponentProps<"div"> & {
  /** Horizontal position as a CSS length or percentage. */
  left: string;
  /** Words in the now tag above the vertical line. */
  label: ReactNode;
  /** Tag alignment around the line; defaults to middle. */
  align?: "start" | "middle" | "end"
}) {
  return (
    <div {...props} className={cx("fx-now-line", align !== "middle" && `fx-now-line-${align}`, className)} style={{ left, ...style }}>
      <NowTag>{label}</NowTag>
    </div>
  );
}


export type AxisMark = {
  /** Marker instant in epoch milliseconds. */
  at: number;
  /** Non-status fill. Ink is reserved for text and now. */
  fill?: "accent" | "grey";
  /** Category or deal-stage hue for the square; a non-plain tone takes precedence. */
  hue?: TagHue | "stage-1" | "stage-2" | "stage-3" | "stage-4" | "stage-5";
  /** The thing's name ("Verde Mobility"). */
  label: ReactNode;
  /** A note after it ("4 days past", "120k", "before"). */
  note?: ReactNode;
  /** plain: the accent's square; urgent: ruby; attention: amber; done: the grey mark. */
  tone?: "plain" | "urgent" | "attention" | "done";
  /** An open square: a deadline "before" a date, not a date. */
  open?: boolean;
  /** The square's side in px (`markSize` turns a value into one). */
  size?: number;
};

export type AxisLane = {
  /** Stable React key for the lane. */
  id: string;
  /** Visible lane name. */
  name: ReactNode;
  /** Supporting line beneath the lane name. */
  detail?: ReactNode;
  /** Optional stored person hue for the lane's identity mark. */
  hue?: PersonHue;
  /** Dated marks plotted within this lane. */
  marks: readonly AxisMark[]
};

export type TimeAxisProps = Omit<ComponentProps<"div">, "children"> & {
  /** The instrument's accessible name ("Close dates, open deals"). */
  label: string;
  /** Start and end of the plotted time range in epoch milliseconds. */
  span: AxisSpan;
  /** Caller-supplied current instant in epoch milliseconds. */
  now: number;
  /** The now tag's words ("now · Thu 15 Oct 11:42"). */
  nowLabel: ReactNode;
  /** Draws "soon" from now to here. */
  soonUntil?: number;
  /** Named lanes and their marks in display order. */
  lanes: readonly AxisLane[];
  /** Days between day ticks (default 7). */
  every?: number;
  /** Explicit tick positions and labels; omission generates UTC day and month ticks, the months named in the lang attribute's locale, else en-GB. */
  ticks?: readonly AxisTick[];
  /** Opt in to measured labels that never cross the now line or each other; legacy output is unchanged without it. */
  settle?: boolean;
  /** Settles the labels as `settle` does (kept for existing callers): shifted inside the plot, flipped, then moved a row before a name is cut. */
  labelFit?: "shift";
  /** Additional classes on the axis figure, inside its scroll region. */
  className?: string;
};

/** The time axis. Server-rendered; with `settle` its labels are measured in the browser (TimeAxisSettled.tsx). */
export function TimeAxis(props: TimeAxisProps) {
  return props.settle || props.labelFit === "shift" ? <SettledTimeAxis {...props} settle /> : <AxisView {...props} settled={[]} />;
}

/** The axis drawn from its props and, when settling, the measured label places. No hooks, so it renders anywhere. */
export function AxisView({
  label,
  span,
  now,
  nowLabel,
  soonUntil,
  lanes,
  every,
  ticks,
  settle: shouldSettle = false,
  labelFit,
  settled,
  className,
  ref,
  ...props
}: TimeAxisProps & {
  /** Measured lane widths and label placements, aligned with the lanes array. */
  settled: ReadonlyArray<{
    /** Measured lane track width in CSS pixels. */
    width: number;
    /** Settled label positions in the same order as the lane's marks. */
    labels: SettledLabel[]
  }>;
  /** Ref to the outer scroll region used for measurement. */
  ref?: Ref<HTMLDivElement>
}) {
  const zones = axisZones(span, now, soonUntil);
  return (
    <div {...props} ref={ref} className="fx-axis-scroll" role="region" aria-label={label} tabIndex={0}>
      <figure className={cx("fx-axis", className)} data-label-fit={labelFit} aria-label={label} style={{ margin: 0 }}>
        <ol className="fx-axis-scale" aria-hidden="true">
          {(ticks ?? axisTicks(span, { every, locale: props.lang || HOUSE_LOCALE })).map((tick) => (
            <li key={tick.at} className={cx("fx-axis-tick", tick.major && "fx-axis-tick-major")} style={{ left: axisPercent(span, tick.at) }}>
              <span>{tick.label}</span>
            </li>
          ))}
        </ol>
        <div className="fx-axis-plot" aria-hidden="true">
          {zones.past && <div className="fx-axis-past" style={zones.past} />}
          {zones.soon && <div className="fx-axis-soon" style={zones.soon} />}
          {zones.now && <NowLine left={zones.now} label={nowLabel} align={nowTagAlign(span, now)} />}
        </div>
        <ul className="fx-axis-lanes">
          {lanes.map((lane, laneIndex) => (
            <li key={lane.id} className="fx-axis-lane" data-hue={lane.hue} data-settled={shouldSettle || undefined}
              style={shouldSettle ? { minHeight: `${Math.max(78, 22 + 2 * Math.max(28, ...(settled[laneIndex]?.labels.map(place => 28 + 22 * place.row + (place.stacked ? 16 : 0)) ?? [])))}px` } : undefined}>
              <div className="fx-axis-name">
                <span>{lane.hue && <i className="fx-axis-lane-dot" aria-hidden="true" />}{lane.name}</span>
                {lane.detail != null && <small>{lane.detail}</small>}
              </div>
              <ul className="fx-axis-track">
                {lane.marks.map((mark, i) => {
                  const place = shouldSettle ? settled[laneIndex]?.labels[i] : undefined;
                  const words = [mark.label, mark.note].filter(word => typeof word === "string" || typeof word === "number");
                  return (
                  <li
                    key={i}
                    className={cx(
                      "fx-axis-mark",
                      mark.tone && mark.tone !== "plain" && `fx-axis-mark-${mark.tone}`,
                      mark.open && "fx-axis-mark-open",
                      labelFlips(span, mark.at, now) && "fx-axis-mark-flip",
                    )}
                    data-fill={mark.fill}
                    data-mark-hue={mark.hue}
                    style={{ left: axisPercent(span, mark.at), ...(mark.size ? ({ "--fx-mark": `${mark.size}px` } as CSSProperties) : {}) }}
                  >
                    <i aria-hidden="true" />
                    <span className="fx-axis-label" title={shouldSettle && (typeof mark.label === "string" || typeof mark.label === "number") ? words.join(" · ") : undefined}
                      data-align={place?.align === "end" ? "end" : undefined} data-stacked={place?.stacked || undefined}
                      style={place ? {
                        left: `${place.left - axisFraction(span, mark.at) * settled[laneIndex]!.width}px`,
                        right: "auto", width: `${place.width}px`, maxWidth: "none",
                        top: `${place.side === "above" ? -28 - (place.stacked ? 16 : 0) - place.row * 22 : 12 + place.row * 22}px`,
                      } : undefined}>
                      <b>{mark.label}</b>
                      {mark.note != null && <small>{mark.note}</small>}
                    </span>
                  </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      </figure>
    </div>
  );
}

/**
 * A wait read against two thresholds (the reply line and the breach): a 28px
 * gauge whose fill ends in the ink "now" tick, neutral, then amber past the
 * line, then ruby past the breach, with its words beside it.
 */
export function WaitGauge({ elapsed, line, breach, children }: {
  /** Elapsed waiting duration, using the same units as line and breach. */
  elapsed: number;
  /** Attention threshold in the same duration units as elapsed. */
  line: number;
  /** Urgency threshold and full-scale duration, using the same units as elapsed. */
  breach: number;
  /** Visible waiting-time and threshold wording beside the decorative gauge. */
  children: ReactNode
}) {
  const { fill, tone } = waitGauge(elapsed, line, breach);
  return (
    <span className={cx("fx-wait", tone !== "plain" && `fx-wait-${tone}`)}>
      <span className={cx("fx-gauge", tone !== "plain" && `fx-gauge-${tone}`)} aria-hidden="true">
        <i style={{ width: fill }} />
      </span>
      {children}
    </span>
  );
}
