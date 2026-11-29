/**
 * The persistent three-line wizard footer (PRD §8, "The persistent footer").
 * A pure string builder: no stream, no argv or env, no knowledge of the next
 * step. `commands/init/*` prints the block after each interactive step and a
 * test asserts on the string, which is what keeps §8's honesty line checkable
 * rather than aspirational.
 * The three lines, in the PRD's order:
 *   1. identity  : `foxden <version> · <host>`
 *   2. position  : `step N of M, <title>` plus the key hints
 *   3. honesty   : "nothing applied yet" until the apply phase starts, then
 *                   a live applied/remaining count
 * "Nothing applied yet" is load-bearing (§8): it is what lets an operator
 * press on through a wizard about to touch production. So an absent `applied`
 * is the DEFAULT, and only a real count loses that line.
 */

import type { Capabilities } from "./capabilities.ts";
import { paint } from "./render.ts";

export interface AppliedProgress {
  done: number;
  total: number;
}

export interface FooterState {
  version: string;
  /** The box this run is about to touch: hostname, or `hostname (ip)`. */
  host: string;
  /** 1-based. */
  step: number;
  totalSteps: number;
  title: string;
  /** Absent/undefined → the honesty line. Present → applied/remaining. */
  applied?: AppliedProgress | undefined;
  /** Key hints for line 2. Defaults to the question-phase hints; the apply
   * phase passes "" because there is nothing to press. */
  hints?: string | undefined;
}

const RULE_WIDTH = 60;
const DEFAULT_HINTS = "enter continue · b back · ^C quit";
const ASCII_HINTS = "enter continue - b back - ^C quit";

function rule(caps: Capabilities): string {
  // Never wider than the terminal: at 40 columns a 60-cell rule wrapped and
  // the block was seven lines, not five.
  return (caps.unicode ? "─" : "-").repeat(Math.max(20, Math.min(RULE_WIDTH, caps.columns)));
}

/** The §8 block as one string (no trailing newline). */
export function renderFooter(caps: Capabilities, state: FooterState): string {
  const dot = caps.unicode ? "·" : "-";
  const identity = `foxden ${state.version} ${dot} ${state.host}`;

  const hints = state.hints ?? (caps.unicode ? DEFAULT_HINTS : ASCII_HINTS);
  const position = `step ${state.step} of ${state.totalSteps}: ${state.title}${hints ? `   ${hints}` : ""}`;

  const honesty = state.applied
    ? `applied ${state.applied.done} of ${state.applied.total} ${dot} ${
        state.applied.total - state.applied.done
      } remaining`
    : "nothing applied yet";

  const bar = rule(caps);
  return [bar, identity, position, honesty, bar]
    .map((line) => (line === bar ? paint(caps, line, "dim") : line))
    .join("\n");
}
