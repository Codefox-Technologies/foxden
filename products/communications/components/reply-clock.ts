// Nothing here reads the time: `now` is passed in, so a render and its hydration agree.
import { axisFraction, type AxisSpan } from "@/packages/brand/react/time-axis";

/** A reply is due within an hour of the visitor's message. */
export const REPLY_LINE_MS = 3_600_000;
/** Past four hours it is a breach. */
export const REPLY_BREACH_MS = 4 * REPLY_LINE_MS;

/** Where the wait stands against its two thresholds. */
type ReplyStage = "waiting" | "due" | "breached";

/** A late zone: where it sits on the span, and whether now has passed into it. */
type ReplyZone = {
  /** Left edge as a CSS percentage of the span. */
  left: string;
  /** Width as a CSS percentage of the span. */
  width: string;
  /** Now has passed this zone's start, so it fills. */
  past: boolean;
};

type ReplyClockReading = {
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

/** `since` is `waitingSince`, the timestamp the row's gauge reads, so the two never disagree. */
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

export { waitedWords } from "@/packages/brand/react/time-axis";
