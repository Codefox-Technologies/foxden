/**
 * The settle (plan §4, M5): a spinner or bar becoming a verdict: the glyph
 * lands bold in its role colour for `MOTION.settleFlashMs`, then relaxes to
 * what `statusLine`'s `done`/`fail` print byte for byte (the settled output is
 * the contract). The flash needs colour, so `color: "none"` or `--no-anim` gets
 * one frame: a glyph swap, never a blink; `--json`/`--quiet` print nothing.
 * `settleRows` is the same moment for an already laid-out grid, with the hold
 * shrunk so the whole grid stays under `MOTION.revealCapMs`.
 */

import type { Capabilities } from "./capabilities.ts";
import { ERASE_LINE, MOTION } from "./motion.ts";
import { paint, symbol, type Role, type SymbolKind } from "./render.ts";
import { defaultStreams } from "./streams.ts";
import { sleep as defaultSleep } from "./sleep.ts";

export type SettleKind = SymbolKind;

const ROLE: Record<SettleKind, Role> = { ok: "ok", warn: "warn", fail: "error" };

/** `[boldFrame, finalFrame]`, no trailing newline: bold = glyph in bold AND its
 * role (nested paints: `heading` is the bold slot, so no hand-typed SGR);
 * final = `statusLine`'s verdict line. Under `color: "none"` both are plain. */
export function settle(caps: Capabilities, kind: SettleKind, text: string): [string, string] {
  const glyph = symbol(caps, kind);
  const role = ROLE[kind];
  return [
    `${paint(caps, paint(caps, glyph, "heading"), role)} ${text}`,
    `${paint(caps, glyph, role)} ${text}`,
  ];
}

export interface PlaySettleDeps {
  write?: (s: string) => void;
  setTimeoutImpl?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  /** The caller's `motion(...)`: this module never reads argv. */
  allowMotion?: boolean;
}

/** Bold frame, flash hold, erase, final frame + newline. */
export function playSettle(
  caps: Capabilities,
  kind: SettleKind,
  text: string,
  deps: PlaySettleDeps = {},
): Promise<void> {
  const write = deps.write ?? defaultStreams().err;
  const setTimeoutImpl =
    deps.setTimeoutImpl ?? ((fn: () => void, ms: number) => setTimeout(fn, ms) as ReturnType<typeof setTimeout>);
  if (caps.json || caps.quiet) return Promise.resolve();

  const [bold, final] = settle(caps, kind, text);
  if (deps.allowMotion === false || caps.color === "none") {
    write(`${final}\n`);
    return Promise.resolve();
  }
  write(bold);
  return new Promise((resolve) => {
    setTimeoutImpl(() => {
      write(`${ERASE_LINE}${final}\n`);
      resolve();
    }, MOTION.settleFlashMs);
  });
}

/** One row to settle; `kind` names its glyph, a verdictless row prints as is. */
export interface SettleRow {
  kind?: SettleKind;
  line: string;
}

export interface SettleRowsDeps {
  write?: (s: string) => void;
  sleep?: (ms: number) => Promise<void>;
}

/** An SGR sequence: the paint a verdict glyph always sits in. */
const SGR = "\x1b\\[[0-9;]*m";

/** The row's bold frame: its verdict glyph (the first right after a paint)
 * moved into the `heading` slot: what `paint(paint(glyph,"heading"),role)`
 * gives. No painted glyph, no flash: the `color: "none"` case. */
function boldRow(caps: Capabilities, row: SettleRow): string | null {
  if (row.kind === undefined) return null;
  const glyph = symbol(caps, row.kind);
  // No glyph (`✓ ⚠ ✗`, `OK WARN FAIL`) is a regex metacharacter.
  const at = new RegExp(`(${SGR})${glyph}`).exec(row.line);
  if (at === null) return null;
  const bold = `${at[1]}${paint(caps, glyph, "heading")}`;
  return `${row.line.slice(0, at.index)}${bold}${row.line.slice(at.index + at[0].length)}`;
}

/** Settle a grid row by row: bold, hold, erase, plain. Each frame is its own
 * write so a test reads the sequence back. The caller already asked `motion()`.
 * The hold is shared only across flashing rows, so headers cost nothing. */
export async function settleRows(
  caps: Capabilities,
  rows: ReadonlyArray<SettleRow>,
  deps: SettleRowsDeps = {},
): Promise<void> {
  const write = deps.write ?? defaultStreams().out;
  const sleep = deps.sleep ?? defaultSleep;
  const verdicts = rows.filter((row) => row.kind !== undefined).length;
  const hold = Math.min(MOTION.settleFlashMs, Math.floor(MOTION.revealCapMs / Math.max(1, verdicts)));
  for (const row of rows) {
    const bold = boldRow(caps, row);
    if (bold !== null && bold !== row.line) {
      write(bold);
      await sleep(hold);
      write(ERASE_LINE);
    }
    write(`${row.line}\n`);
  }
}

export interface SettleOrPrintDeps extends SettleRowsDeps {
  allowMotion?: boolean;
}

/** A laid-out grid, settled where that can be seen and plain elsewhere: the
 * branch four commands each hand-rolled. A pipe, no colour or `--no-anim` gets
 * the plain rows in one burst, no cursor byte. */
export async function settleOrPrint(
  rows: ReadonlyArray<SettleRow>,
  caps: Capabilities,
  deps: SettleOrPrintDeps = {},
): Promise<void> {
  const { allowMotion, ...rest } = deps;
  if (allowMotion !== false && caps.interactive && caps.color !== "none") {
    await settleRows(caps, rows, rest);
    return;
  }
  const write = deps.write ?? defaultStreams().out;
  for (const row of rows) write(`${row.line}\n`);
}
