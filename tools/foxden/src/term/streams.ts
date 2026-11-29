/**
 * The default streams: the one source of a primitive's default writer, and of
 * the stdin a key wait or cursor query listens on.
 * Plan §10b: nothing below `main.ts` reads the process. Writing is I/O, not a
 * read, so primitives keep a default writer: but fourteen files spelling
 * `process.stdout.write` is fourteen places a test cannot pin. This file is
 * the one place that does it.
 * Resolved at call time, never at import: a test swapping
 * `process.stdout.write` (`machine-interface.test.ts`) must see its swap.
 */

export interface Streams {
  /** stdout: documents, help, the grid. */
  out: (s: string) => void;
  /** stderr: prose, the spinner, the bars, the ladder. */
  err: (s: string) => void;
  /** stdin, for primitives listening for a key or a terminal's reply. A
   * caller with its own stream passes it as a dep. */
  stdin: NodeJS.ReadStream;
}

export function defaultStreams(): Streams {
  return {
    out: (s) => void process.stdout.write(s),
    err: (s) => void process.stderr.write(s),
    stdin: process.stdin,
  };
}

/** A report command's default sink (doctor, status, checkup): whole lines
 * through `console.log` (what run-level tests read), a partial frame (a
 * settle's newline-less bold row) straight to stdout. Same bytes either way. */
export function writeLines(s: string): void {
  if (s.endsWith("\n")) console.log(s.slice(0, -1));
  else defaultStreams().out(s);
}
