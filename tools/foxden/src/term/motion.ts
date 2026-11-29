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
  return motionDecision(caps, argv, env).allowed;
}

/** `motion()` plus the deciding fact, for `foxden terminal`: the same
 * predicate, same order, not a second one. */
export function motionDecision(
  caps: Pick<Capabilities, "interactive" | "color" | "json" | "quiet">,
  argv: readonly string[],
  env: Record<string, string | undefined>,
): { allowed: boolean; why: string } {
  if (argv.includes("--no-anim")) return { allowed: false, why: "--no-anim" };
  if (env.FOXDEN_NO_ANIM !== undefined) return { allowed: false, why: "FOXDEN_NO_ANIM is set" };
  if (caps.json) return { allowed: false, why: "--json" };
  if (caps.quiet) return { allowed: false, why: "--quiet" };
  if (!caps.interactive) return { allowed: false, why: "not interactive (see above)" };
  if (caps.color === "none") return { allowed: false, why: "no colour to redraw in (see above)" };
  return { allowed: true, why: "interactive, in colour, nothing said against it" };
}

/**
 * Which rung a redrawing primitive is on: the ONE predicate, so `live.ts`,
 * `bar.ts` and `ladder.ts` cannot disagree (they did: different streams).
 *  - `live`: interactive, colour, stderr a TTY, no `--json`/`--quiet`. Frames
 *    redraw on stderr, so stderr must be the TTY: else `foxden doctor 2>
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
  /** The fox shuts its eyes after this long with nothing happening. */
  sleepAfterMs: 90_000,
  /** One breath of the sleeping fox (`fox/state.ts`). */
  sleepBreathMs: 4000,
  introMaxMs: 1000,
  /** Budget meters fill from empty on first draw. */
  budgetRevealMs: 300,
  /** The intro (`term/banner.ts`): the mark turns at ~13 fps… */
  bannerSpinMs: 50,
  bannerRevealMs: 14,
  bannerBlinkHoldMs: 220,
  /** …and closes its eyes for a beat. Under §9.8's 3 s ceiling. */
  bannerBlinkShutMs: 90,
  /** Ambient idle (`term/blinker.ts`): a gesture every 1.5–3.6 s. */
  blinkGapMinMs: 1500,
  blinkGapMaxMs: 3600,
  blinkShutMs: 120,
  blinkDoubleGapMs: 180,
  /** A glance holds long enough to read as looking, not a flicker. */
  glanceHoldMs: 720,
  twitchHoldMs: 130,
  /** Wait for a cursor report: long enough for the far end of an SSH session. */
  cursorReplyMs: 400,
} as const;
