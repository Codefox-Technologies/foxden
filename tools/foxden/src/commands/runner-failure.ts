/**
 * The one place a RunnerError becomes a sentence. The port throws when a command
 * could not be run at all; `doctor` reports that per-probe, every other command
 * wraps its body in `withRunnerGuard` rather than letting a Bun stack trace
 * reach the top (PRD §9.8 rule 3). A missing saved capacity file is also an
 * actionable not-ready refusal, rather than an unexpected CLI crash.
 * The port keeps throwing on purpose: mapping a missing `docker` to exit 127
 * would look like an ordinary non-zero exit and `status` would say "healthy, 0
 * services". Unexpected errors are re-thrown untouched.
 */
import { RunnerError, isMissingExecutable, unreachableHost } from "../ports/runner.ts";
import { stopActiveBars } from "../term/bar.ts";
import type { Capabilities } from "../term/capabilities.ts";
import { failJson } from "../term/json.ts";
import { stopActiveLadders } from "../term/ladder.ts";
import { stopActivePulses } from "../term/live.ts";
import { ComposeTopologyError } from "../stack/compose.ts";
import { ElevationRefused } from "../elevate.ts";

/** Same code as "not installed": the fix is a command, not a bug report. */
export const NOT_READY_EXIT_CODE = 3;

/** The operator-facing line for runner or topology failures; otherwise null.
 * `command` is the "foxden status" prefix. */
export function explainRunnerError(command: string, err: unknown): string | null {
  if (err instanceof ComposeTopologyError) return `${command}: ${err.message}`;
  const denied = permissionDenied(err);
  if (denied !== null) {
    // A product's.env and the box's backups are root's (soft-launch test: `foxden settings` as an
    // ordinary user said "something went wrong that this command did not expect" and asked for a bug report).
    // foxden asks for root itself when this user is not root (src/elevate.ts); a denial reaching here had no one to ask.
    return (
      `${command}: ${denied} can be opened only by root.\n` +
      "  → run it in a terminal: foxden asks for your sudo password when a step needs root\n" +
      "  → or give this user passwordless sudo on this server"
    );
  }
  if (err instanceof ElevationRefused) return err.message.replace(/^foxden:/, `${command}:`);
  if (!(err instanceof RunnerError)) return null;
  const binary = err.argv[0] ?? "the command";
  if (isMissingExecutable(err)) {
    return `${command}: ${binary} is not installed on this server (or not on $PATH).\n  → run \`foxden status --full\` to see everything this server is still missing.`;
  }
  const host = unreachableHost(err);
  if (host !== null) {
    // The box never answered: nothing is missing, it is not there. ssh's 255
    // came back as an ordinary result and every command said "not installed,
    // run `foxden install`" (2026-09-04 audit 9.6).
    return (
      // ssh's own words often already end in a full stop, so exactly one.
      `${command}: ${err.message.replace(/\.$/, "")}.\n` +
      `  → foxden server add ${host}   tries again, and says what is in the way`
    );
  }
  if (err.kind === "timeout") {
    return `${command}: ${err.message}.`;
  }
  return `${command}: could not run \`${err.argv.join(" ")}\`: ${err.message}.`;
}

/** The path a filesystem call was refused, when `err` is that refusal; otherwise null. */
function permissionDenied(err: unknown): string | null {
  if (err === null || typeof err !== "object") return null;
  const { code, path } = err as { code?: unknown; path?: unknown };
  if (code !== "EACCES" && code !== "EPERM") return null;
  return typeof path === "string" && path !== "" ? path : "a file it needs";
}

/** Runs `body`, converting a runner failure into the line above plus exit 3. */
export async function withRunnerGuard(
  command: string,
  args: readonly string[],
  caps: Capabilities,
  body: () => Promise<number>,
): Promise<number> {
  try {
    return await body();
  } catch (err) {
    // A pulse, bar or ladder may still be drawing on the lines the message is
    // about to take, cursor hidden, its interval holding the process open.
    stopActivePulses();
    stopActiveBars();
    stopActiveLadders();
    const message = explainRunnerError(command, err);
    if (message === null) throw err;
    // One refusal helper: the card on a terminal, the standard document with
    // the `→` lines as `hints` under --json.
    return failJson(args.includes("--json"), message, { code: NOT_READY_EXIT_CODE, caps });
  }
}
