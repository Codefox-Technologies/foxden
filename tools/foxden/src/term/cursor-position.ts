/**
 * Where the cursor is, asked of the terminal.
 * The launcher's ambient blink repaints the mark at an absolute row, so it
 * needs the banner's row. Clearing the screen to force row 1 used to push a
 * screenful of blanks and another fox into scrollback every turn. Instead ask:
 * DSR (`ESC [ 6 n`) is answered on stdin with `ESC [ row ; col R` by every
 * emulator anyone runs a CLI in. A silent one gets `MOTION.cursorReplyMs` and
 * a static fox; nothing is ever cleared.
 * stdin goes raw for the exchange and comes back exactly as it was, before any
 * prompt library has touched it. Bytes arriving with the report that are not
 * the report (a key typed ahead) are put back for whoever reads next.
 */

import { MOTION } from "./motion.ts";
import { defaultStreams } from "./streams.ts";

export interface CursorStream {
  isTTY?: boolean;
  isRaw?: boolean;
  setRawMode?(raw: boolean): unknown;
  on(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  off(event: "data", listener: (chunk: Buffer | string) => void): unknown;
  resume(): unknown;
  pause(): unknown;
  unshift?(chunk: Buffer): unknown;
}

export interface CursorQueryDeps {
  /** The stream the terminal answers on. Defaults to stdin (`term/streams.ts`). */
  stdin?: CursorStream;
  write?: (s: string) => void;
  timeoutMs?: number;
}

const REPORT = /\x1b\[(\d+);(\d+)R/;

/** The row and column in a DSR reply, or null when `text` holds none. */
export function parseCursorReport(text: string): { row: number; col: number } | null {
  const m = REPORT.exec(text);
  return m ? { row: Number(m[1]), col: Number(m[2]) } : null;
}

/** The 1-based row the cursor is on, or null when the terminal did not say. */
export function queryCursorRow(deps: CursorQueryDeps = {}): Promise<number | null> {
  const streams = defaultStreams();
  const stdin = deps.stdin ?? (streams.stdin as unknown as CursorStream);
  const write = deps.write ?? streams.out;
  // A late reply reaches the next prompt as keystrokes clack ignores.
  const timeoutMs = deps.timeoutMs ?? MOTION.cursorReplyMs;
  if (!stdin.isTTY || typeof stdin.setRawMode !== "function") return Promise.resolve(null);

  return new Promise((resolve) => {
    let buffer = "";
    const wasRaw = stdin.isRaw === true;
    let done = false;
    const finish = (row: number | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stdin.off("data", onData);
      if (!wasRaw) stdin.setRawMode!(false);
      stdin.pause();
      const rest = buffer.replace(REPORT, "");
      if (rest.length > 0 && typeof stdin.unshift === "function") stdin.unshift(Buffer.from(rest));
      resolve(row);
    };
    const onData = (chunk: Buffer | string): void => {
      buffer += chunk.toString();
      const report = parseCursorReport(buffer);
      if (report) finish(report.row);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    stdin.setRawMode!(true);
    stdin.on("data", onData);
    stdin.resume();
    write("\x1b[6n");
  });
}
