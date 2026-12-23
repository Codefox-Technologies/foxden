/**
 * Motion: the one predicate and the one timing table (ux-plan §4). Every
 * animation asks `motion()` before moving and paces from `MOTION`; nothing else
 * reads `--no-anim`/`FOXDEN_NO_ANIM`, and `tests/unit/motion.test.ts` sweeps
 * `src/` for a second reader. It answers "may this run move?", not whether the
 * thing is shown: that is `caps.*` and each renderer's business (rule 5).
 */
import type { Capabilities } from "./capabilities.ts";

/** May anything move? False under `--no-anim`, `FOXDEN_NO_ANIM`, non-interactive,
 * `--json`, `--quiet`, or no colour (a terminal that cannot colour a glyph cannot
 * be trusted to redraw one in place). */
export function motion(
  caps: Pick<Capabilities, "interactive" | "color" | "json" | "quiet">,
  argv: readonly string[],
  env: Record<string, string | undefined>,
): boolean {
  if (argv.includes("--no-anim") || env.FOXDEN_NO_ANIM !== undefined) return false;
  return !caps.json && !caps.quiet && caps.interactive && caps.color !== "none";
}

/**
 * Which rung a redrawing primitive is on: the ONE predicate, so `live.ts`,
 * `bar.ts` and `ladder.ts` cannot disagree (they did: different streams).
 *  - `live`: interactive, colour, stderr a TTY, no `--json`/`--quiet`. Frames
 *    redraw on stderr, so stderr must be the TTY: else `foxden status --full 2>
 *    doctor.log` filled the log with cursor bytes.
 *  - `silent`: `--json`/`--quiet`. `static`: one line per event, never a redraw.
 * `--no-anim` is invisible to caps by design: each primitive takes the caller's
 * `motion()` answer as a dep and treats a refusal as `static`.
 */
export function liveTier(
  caps: Pick<Capabilities, "interactive" | "color" | "json" | "quiet" | "stderrIsTTY">,
): "live" | "static" | "silent" {
  if (caps.json || caps.quiet) return "silent";
  if (caps.interactive && caps.color !== "none" && caps.stderrIsTTY) return "live";
  return "static";
}

/** The braille spinner and its ASCII fold, shared with the ladder. */
export const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
export const ASCII_FRAMES = ["|", "/", "-", "\\"] as const;
/** CR then erase-line: every in-place redraw starts here. */
export const ERASE_LINE = "\r\x1b[2K";
/** Erase to end of screen: clears what a shrinking block leaves below. */
export const ERASE_BELOW = "\x1b[J";
export const cursorUp = (n: number): string => (n > 0 ? `\x1b[${n}A` : "");

/** Every duration in one place (plan §4). Milliseconds. */
export const MOTION = {
  spinnerFrameMs: 80,
  /** A bar redraws no faster than this, and only when its cells change. */
  barFrameMs: 84,
  /** A reveal never takes longer than this in total; a keypress skips the rest. */
  revealCapMs: 1200,
  settleFlashMs: 90,
} as const;
