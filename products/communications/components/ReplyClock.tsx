"use client";
import { NowLine } from "@/packages/brand/react/Now";
import { nowTagAlign } from "@/packages/brand/react/time-axis";
import { clockTime } from "@codefox/shared/format";
import { replyClock, waitedWords } from "./reply-clock";

/**
 * Culpeo's instrument (den canon v9, §8): the reply clock, above the open
 * conversation's thread. From the visitor's unanswered message to the 1 hour
 * reply line and the 4 hour breach, with both late zones drawn as hairlines
 * that fill only once now has passed them.
 *
 * It draws no colour of its own. "Now" is the suite's one marker and is ink
 * and only ink (`NowLine`, canon §7.7); the wait is neutral, then the status
 * amber past the line, then the status ruby past four hours — the same three
 * steps the wait gauge takes in every row of the list, because they are the
 * same reading. The arithmetic is `reply-clock.ts`.
 */
export function ReplyClock({
  since,
  now,
  who,
}: {
  /** When the visitor wrote and is still unanswered; null draws nothing. */
  since: string | null;
  /** The instant to read the clock at, passed in so a test can pin it. */
  now: number;
  /** The visitor's name, for the sentence under the clock. */
  who: string;
}) {
  const clock = replyClock({ since, now });
  if (!clock) return null;
  const waited = waitedWords(clock.elapsed);
  const due = clockTime(clock.dueAt);
  const breach = clockTime(clock.breachAt);
  // What it says has to be what it draws, in whichever tense is true (canon
  // §10): "is due" before the line, "was due" after it, and the breach spoken
  // as past only once it has actually passed.
  const spoken = `Reply clock: ${who} wrote at ${clockTime(clock.since)} and has waited ${waited}. ${
    clock.stage === "waiting"
      ? `A reply is due by ${due}, and past ${breach} it is a breach.`
      : clock.stage === "due"
        ? `A reply was due by ${due}, and past ${breach} it is a breach.`
        : `A reply was due by ${due} and the breach passed at ${breach}.`
  }`;
  return (
    <figure className="rclock" data-stage={clock.stage} aria-label={spoken}>
      <div className="rclock-head">
        <span className="rclock-title">Reply clock</span>
        <span className="rclock-waited">{waited} waited</span>
      </div>
      {/* One time axis, three regions on it: the wait so far, then the two
          late zones. Every position is a percentage of the same span, so the
          now line and the two ticks cannot drift apart. */}
      <div className="rclock-plot" aria-hidden="true">
        <span className="rclock-track" />
        <span className="rclock-zone" data-zone="due" data-past={clock.due.past || undefined} style={{ left: clock.due.left, width: clock.due.width }} />
        <span className="rclock-zone" data-zone="breach" data-past={clock.breach.past || undefined} style={{ left: clock.breach.left, width: clock.breach.width }} />
        <span className="rclock-elapsed" style={{ width: clock.nowAt }} />
        <span className="rclock-tick" style={{ left: clock.dueAtPercent }} />
        <span className="rclock-tick" style={{ left: clock.breachAtPercent }} />
        <NowLine left={clock.nowAt} label={`now · ${clockTime(clock.now)}`} align={nowTagAlign(clock.span, clock.now)} />
      </div>
      {/* The thresholds written where they act (canon §10), in the order the
          axis above runs. */}
      <figcaption className="rclock-legend">
        <span>
          {who} wrote <time dateTime={new Date(clock.since).toISOString()}>{clockTime(clock.since)}</time>
        </span>
        <span data-zone="due" data-past={clock.due.past || undefined}>reply due {due}</span>
        <span data-zone="breach" data-past={clock.breach.past || undefined}>breach {breach}</span>
      </figcaption>
    </figure>
  );
}
