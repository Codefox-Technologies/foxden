/**
 * The one console capture the command tests share. Both streams matter: a
 * refusal lands on stderr (`failJson`), the report on stdout — and a command
 * writes through `console.log` AND the bound `process.stdout.write` the
 * spinner/bar use, so all four are swapped and all four are restored.
 * `console.error` is in the set although nothing under `src/` calls it — it is
 * the net that catches one arriving, and it would otherwise print over a run.
 *
 * Always restore in a `finally`: a throw with the writes still swapped hides
 * every later test's output, including the reporter's.
 *
 * `eol` ends each `console.log` line with the newline the terminal saw, for the
 * tests that read `out.join("")` as one screen and so cannot tell a logged line
 * from the spinner frame written beside it. Without it a caller joins on "\n".
 */
export interface Capture {
  out: string[];
  err: string[];
  restore: () => void;
}

export function captureConsole(opts: { eol?: boolean } = {}): Capture {
  const out: string[] = [];
  const err: string[] = [];
  const nl = opts.eol ? "\n" : "";
  const log = console.log;
  const error = console.error;
  const stdout = process.stdout.write.bind(process.stdout);
  const stderr = process.stderr.write.bind(process.stderr);
  console.log = ((...a: unknown[]) => out.push(a.map(String).join(" ") + nl)) as typeof console.log;
  console.error = ((...a: unknown[]) => err.push(a.map(String).join(" ") + nl)) as typeof console.error;
  process.stdout.write = ((c: string) => (out.push(String(c)), true)) as typeof process.stdout.write;
  process.stderr.write = ((c: string) => (err.push(String(c)), true)) as typeof process.stderr.write;
  return {
    out,
    err,
    restore: () => {
      console.log = log;
      console.error = error;
      process.stdout.write = stdout;
      process.stderr.write = stderr;
    },
  };
}

/**
 * One stream at a time, for the tests that read stdout and stderr apart: a
 * `--json` document is one stdout chunk, and the note printed beside it must
 * not be mixed into what gets parsed. Same `finally` rule as above.
 */
function captureStream(name: "stdout" | "stderr"): { chunks: string[]; restore: () => void } {
  const stream = process[name];
  const chunks: string[] = [];
  const original = stream.write.bind(stream);
  stream.write = ((chunk: string) => (chunks.push(String(chunk)), true)) as typeof stream.write;
  return { chunks, restore: () => void (stream.write = original) };
}

export const captureStdout = () => captureStream("stdout");
export const captureStderr = () => captureStream("stderr");
