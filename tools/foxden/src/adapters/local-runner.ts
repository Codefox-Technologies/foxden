import type { CommandRunner, RunOptions, RunResult } from "../ports/runner.ts";
import { RunnerError } from "../ports/runner.ts";
import type { Env } from "../term/capabilities.ts";
import { defaultStreams } from "../term/streams.ts";

/**
 * Reads a pipe to its end, handing each chunk on as it lands and returning the
 * whole. `Response(stream).text()` gave the whole only: the pull's bar used to
 * appear once the pull was over. The decoder is streaming so a multi-byte
 * character split across reads is not mangled.
 */
async function drain(stream: ReadableStream<Uint8Array>, onChunk: (chunk: string) => void): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const bytes of stream) {
    const chunk = decoder.decode(bytes, { stream: true });
    if (chunk === "") continue;
    text += chunk;
    onChunk(chunk);
  }
  const tail = decoder.decode();
  if (tail !== "") {
    text += tail;
    onChunk(tail);
  }
  return text;
}

/**
 * The argv as an error may repeat it. `RunnerError`'s message and `argv` both
 * reach the screen (`runner-failure.ts` prints `err.argv.join(" ")`), and
 * `claude mcp add --header "Authorization: Bearer <key>"` is a real argv here:
 * a spawn failure used to print the product's MCP key. Masked at the source so
 * no caller has to remember (SB1.11).
 */
export function redactArgv(argv: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]!;
    if (/^authorization:/i.test(word)) out.push("Authorization: ••••");
    // A regex, not string literals: security-check.sh check 4 greps src/ for
    // the quoted short flag as an argv shape it forbids.
    else if (/^(?:--header|-H)$/.test(word)) {
      out.push(word);
      if (i + 1 < argv.length) {
        out.push("••••");
        i++;
      }
    } else out.push(word);
  }
  return out;
}

/** How many runs `--debug` has numbered this process: one count across every runner. */
let traced = 0;

/**
 * Shells out via Bun.spawn. argv is always an array: never a shell string,
 * never interpolation: so untrusted input can never be re-parsed as shell.
 */
export class LocalRunner implements CommandRunner {
  /** What every child inherits (`opts.env` lays over it): the command's
   * `deps.env`, never the process's (plan §10b), so a test can pin it. */
  constructor(
    private readonly env: Env,
    /** Where `--debug` lines go: stderr, so a `--json` document on stdout stays one document. */
    private readonly trace: (line: string) => void = (line) => defaultStreams().err(line),
  ) {}

  /** `--debug` (FOXDEN_DEBUG=1): every child foxden starts, ssh, docker, tofu, as argv, then its exit and how
   * long it took. What reaches the child besides argv is counted, never shown: stdin carries secrets by design, and
   * an env value can be a cloud credential. argv is safe to show: no secret rides it (security-check.sh 4 and 5). */
  async run(argv: string[], opts: RunOptions = {}): Promise<RunResult> {
    if (this.env.FOXDEN_DEBUG !== "1") return this.spawn(argv, opts);
    const started = Date.now();
    const extra = [
      opts.stdin !== undefined ? `stdin ${opts.stdin.length} bytes` : null,
      opts.env ? `env ${Object.keys(opts.env).sort().join(",")}` : null,
      opts.cwd ? `cwd ${opts.cwd}` : null,
    ].filter((x) => x !== null);
    // Numbered: checks run side by side, so an exit line names the run it closes.
    const n = ++traced;
    this.trace(`debug: [${n}] run ${redactArgv(argv).join(" ")}${extra.length > 0 ? `  (${extra.join("; ")})` : ""}\n`);
    try {
      const result = await this.spawn(argv, opts);
      this.trace(`debug: [${n}] exit ${result.code} in ${Date.now() - started}ms\n`);
      return result;
    } catch (err) {
      const why = err instanceof RunnerError ? err.kind : "error";
      this.trace(`debug: [${n}] ${why} after ${Date.now() - started}ms\n`);
      throw err;
    }
  }

  private async spawn(argv: string[], opts: RunOptions): Promise<RunResult> {
    let proc;
    try {
      proc = Bun.spawn(argv, {
        cwd: opts.cwd,
        env: (opts.env ? { ...this.env, ...opts.env } : this.env) as Record<string, string | undefined>,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      });
    } catch (cause) {
      const shown = redactArgv(argv);
      throw new RunnerError(`failed to spawn: ${shown.join(" ")}`, shown, "spawn", cause);
    }

    // Always closed: EOF, rather than a child blocked on a pipe nobody writes.
    // A child may exit before reading what it was sent: a script that fails on its first line, an ssh whose remote
    // command refused. The broken pipe is that exit's consequence, not the run's failure: its code and stderr say what
    // happened, so EPIPE or ECONNRESET (thrown, or rejected later by the sink) never replaces them. Anything else still throws.
    let stdinError: unknown = null;
    const onSinkError = (err: unknown): void => {
      if (!isBrokenPipe(err)) stdinError ??= err;
    };
    try {
      if (opts.stdin !== undefined) settle(proc.stdin.write(opts.stdin), onSinkError);
      settle(proc.stdin.end(), onSinkError);
    } catch (err) {
      onSinkError(err);
    }

    let timedOut = false;
    const timer =
      opts.timeoutMs !== undefined
        ? setTimeout(() => {
            timedOut = true;
            proc.kill();
          }, opts.timeoutMs)
        : undefined;

    const [stdout, stderr, code] = await Promise.all([
      drain(proc.stdout, (chunk) => opts.onOutput?.(chunk, "stdout")),
      drain(proc.stderr, (chunk) => opts.onOutput?.(chunk, "stderr")),
      proc.exited,
    ]);
    if (timer) clearTimeout(timer);

    if (timedOut) {
      const shown = redactArgv(argv);
      throw new RunnerError(`timed out after ${opts.timeoutMs}ms: ${shown.join(" ")}`, shown, "timeout");
    }

    if (stdinError !== null) throw stdinError;
    return { code, stdout, stderr };
  }
}

/** The child closed its stdin: EPIPE, or ECONNRESET, which Bun raises for the same close when it races the write. */
function isBrokenPipe(err: unknown): boolean {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return code === "EPIPE" || code === "ECONNRESET";
}

/** A sink call may answer now or with a promise; a later rejection goes to `onError` instead of going unhandled. */
function settle(result: unknown, onError: (err: unknown) => void): void {
  if (result instanceof Promise) result.catch(onError);
}
