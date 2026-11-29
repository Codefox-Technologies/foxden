/**
 * The terminal is the operator's. `live.ts` and `banner.ts` hide the cursor
 * while animating and show it on finish: neither covers the path that skips
 * finish: **^C**, which used to leave the cursor invisible until `reset`.
 * So a hide is a CLAIM: it registers its restore, and the process handlers
 * below run every outstanding one on all three exits (return, signal, throw).
 * Per clig.dev the interrupt handler restores, prints one line naming what was
 * interrupted, and exits 130. Handlers install lazily on the first claim, so a
 * command that never animates keeps its default ^C.
 */

import { defaultStreams } from "./streams.ts";

const HIDE_CURSOR = "\x1b[?25l";
const SHOW_CURSOR = "\x1b[?25h";

const owed = new Set<() => void>();

/** Extra cleanup an interrupt must run: `live.ts`'s intervals would otherwise
 * hold the process open past the handler. */
const onInterrupt = new Set<() => void>();

let installed = false;

/** Runs every outstanding restore, once. Safe to call repeatedly. */
export function restoreTerminal(): void {
  for (const restore of [...owed]) {
    owed.delete(restore);
    try {
      restore();
    } catch {
      // A gone stream cannot be restored, and that must never be the error the
      // operator sees.
    }
  }
}

/** Arms the handlers before the first claim, so a ^C in the first milliseconds
 * takes the same path as a later one. */
export function armSignals(): void {
  install();
}

function install(): void {
  if (installed) return;
  installed = true;
  process.on("exit", restoreTerminal);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      for (const stop of [...onInterrupt]) {
        try {
          stop();
        } catch {
          /* see above */
        }
      }
      restoreTerminal();
      // On stderr so it never lands in a `--json` document; exit 128 + SIGINT.
      defaultStreams().err(`\nfoxden: interrupted (${signal}).\n`);
      process.exit(signal === "SIGINT" ? 130 : 143);
    });
  }
}

/** Hides the cursor on `write` and returns the show. Calling it twice is a
 * no-op; not calling it is covered by the handlers above. */
export function claimCursor(write: (s: string) => void): () => void {
  install();
  write(HIDE_CURSOR);
  const restore = (): void => write(SHOW_CURSOR);
  owed.add(restore);
  return () => {
    if (!owed.delete(restore)) return;
    restore();
  };
}

const ALT_SCREEN_ON = "\x1b[?1049h\x1b[H";
const ALT_SCREEN_OFF = "\x1b[?1049l";

/** Takes the alternate screen for the launcher and returns the way back,
 * scrollback untouched. Restored by the same handlers as the cursor, so a ^C
 * never strands the operator on a blank screen. */
export function claimScreen(write: (s: string) => void): () => void {
  install();
  write(ALT_SCREEN_ON);
  const restore = (): void => write(ALT_SCREEN_OFF);
  owed.add(restore);
  return () => {
    if (!owed.delete(restore)) return;
    restore();
  };
}

/** Any other restore the terminal is owed: `pause.ts` puts stdin's raw mode
 * back through this, so a ^C while a key wait is armed does not leave the shell
 * with no echo. Returns the function running it now, once. */
export function claimRestore(restore: () => void): () => void {
  install();
  owed.add(restore);
  return () => {
    if (!owed.delete(restore)) return;
    restore();
  };
}

/** Register cleanup an interrupt must run before the process leaves. */
export function releaseOnInterrupt(stop: () => void): () => void {
  install();
  onInterrupt.add(stop);
  return () => void onInterrupt.delete(stop);
}

/** Test seam: the cleanups a ^C would run now, in order. */
export function interruptCleanups(): ReadonlyArray<() => void> {
  return [...onInterrupt];
}

/** Test seam: what the terminal is still owed. */
export function outstandingRestores(): number {
  return owed.size;
}
