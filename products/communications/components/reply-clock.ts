// Culpeo's own instrument (den canon v9, §8): the reply clock. From the
// visitor's unanswered message to the 1 hour reply line and the 4 hour breach,
// with the two late zones as hairlines that fill only once "now" has passed
// them — the clock does not cry wolf.
//
// Headless on purpose: the arithmetic is tested without a DOM
// (tests/reply-clock.test.ts), and nothing here reads the clock — `now` is
// passed in, so a render and its hydration agree and a test can pin it.
//
// Where a moment sits on a span is the suite's geometry (`react/time-axis.ts`,
// canon §7.7), not a second copy of it: the gauge in every row and this clock
// measure the same wait the same way.
import { axisFraction, type AxisSpan } from "@/packages/brand/react/time-axis";

/** A reply is due within an hour of the visitor's message. */
export const REPLY_LINE_MS = 3_600_000;
/** Past four hours it is a breach. */
export const REPLY_BREACH_MS = 4 * REPLY_LINE_MS;

/** Where the wait stands against its two thresholds. */
export type ReplyStage = "waiting" | "due" | "breached";

/** A late zone: where it sits on the span, and whether now has passed into it. */
export type ReplyZone = {
  /** Left edge as a CSS percentage of the span. */
  left: string;
  /** Width as a CSS percentage of the span. */
  width: string;
  /** Now has passed this zone's start, so it fills. */
  past: boolean;
};

export type ReplyClockReading = {
  /** When the visitor wrote, in epoch milliseconds. */
  since: number;
  /** The reply line: `since` + 1 hour. */
  dueAt: number;
  /** The breach: `since` + 4 hours. */
  breachAt: number;
  /** The instant the caller passed. */
  now: number;
  /** How long the visitor has waited, in milliseconds; never negative. */
  elapsed: number;
  stage: ReplyStage;
  /** The plotted range: the wait, the line, the breach and one hour beyond it. */
  span: AxisSpan;
  /** Where the one "now" marker stands, as a CSS percentage. */
  nowAt: string;
  /** The reply line's tick, as a CSS percentage. */
  dueAtPercent: string;
  /** The breach's tick, as a CSS percentage. */
  breachAtPercent: string;
  /** Line to breach. */
  due: ReplyZone;
  /** Breach to the end of the span. */
  breach: ReplyZone;
};

const percent = (fraction: number) => `${Math.round(fraction * 10_000) / 100}%`;

/**
 * The clock, or null when there is nothing to count: a conversation with no
 * unanswered visitor message has no reply due, and a clock drawn from nothing
 * would be the loudest kind of lie.
 *
 * `since` takes the timestamp the rest of the inbox already waits on
 * (`waitingSince`, the visitor's unanswered message), so the clock and the
 * wait gauge in that conversation's row never disagree.
 */
export function replyClock({
  since,
  now,
  line = REPLY_LINE_MS,
  breach = REPLY_BREACH_MS,
}: {
  since: string | number | null | undefined;
  now: number;
  line?: number;
  breach?: number;
}): ReplyClockReading | null {
  const start = typeof since === "number" ? since : since ? Date.parse(since) : NaN;
  if (!Number.isFinite(start)) return null;
  const dueAt = start + line;
  const breachAt = start + breach;
  // One hour past the breach, so the breach zone is a visible hairline before
  // it fills rather than a zero-width edge; the span only grows once the wait
  // runs past it.
  const span: AxisSpan = { start, end: Math.max(breachAt + line, now) };
  const at = (moment: number) => axisFraction(span, moment);
  const dueFraction = at(dueAt);
  const breachFraction = at(breachAt);
  return {
    since: start,
    dueAt,
    breachAt,
    now,
    elapsed: Math.max(0, now - start),
    stage: now >= breachAt ? "breached" : now >= dueAt ? "due" : "waiting",
    span,
    nowAt: percent(at(now)),
    dueAtPercent: percent(dueFraction),
    breachAtPercent: percent(breachFraction),
    due: {
      left: percent(dueFraction),
      width: percent(breachFraction - dueFraction),
      past: now >= dueAt,
    },
    breach: {
      left: percent(breachFraction),
      width: percent(1 - breachFraction),
      past: now >= breachAt,
    },
  };
}

/** "0m", "24m", "1h 24m", "2d 3h": the wait in words, for the figure beside the
 *  clock and inside the row's gauge.
 *
 *  The library owns it, beside `waitGauge`, whose geometry it labels — two
 *  products had already written the same formatter and spelled a wait two ways.
 *  Re-exported here so this module stays the one import the clock needs. */
export { waitedWords } from "@/packages/brand/react/time-axis";
