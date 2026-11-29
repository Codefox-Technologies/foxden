/**
 * The one seam every side effect crosses (architecture notes §2); stays free of
 * anything bun-specific, since SshRunner implements it too.
 * run() NEVER throws on a non-zero exit: callers read `code`. It throws only
 * when the process could not be run to completion: spawn failure, timeout, or
 * an ssh box never reached (whose exit code is ssh's, not the far side's).
 */
export interface RunOptions {
  stdin?: string;
  env?: Record<string, string>;
  cwd?: string;
  timeoutMs?: number;
  /** Output as it arrives, for a bar that must move mid-run. Chunks are the
   * child's RAW bytes: no line framing, no escape filtering; the caller does
   * both. Full text still comes back in `RunResult`. */
  onOutput?: (chunk: string, stream: "stdout" | "stderr") => void;
}

/** For a command that answers in a moment on a healthy box. Every such call
 * passes it, so a box that accepts TCP then stalls becomes a refusal naming the
 * command rather than a `status` that hangs forever. Long work sets its own. */
export const QUICK_TIMEOUT_MS = 30_000;

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CommandRunner {
  run(argv: string[], opts?: RunOptions): Promise<RunResult>;
}

export type RunnerFailureKind = "spawn" | "timeout" | "unreachable";

/** Thrown only for spawn failure, timeout or an unreachable host: never for
 * a non-zero exit. */
export class RunnerError extends Error {
  readonly argv: string[];
  readonly kind: RunnerFailureKind;
  override readonly cause?: unknown;
  /** Set on `"unreachable"` only: a local run has no host to name. */
  readonly host?: string;

  constructor(message: string, argv: string[], kind: RunnerFailureKind, cause?: unknown, host?: string) {
    super(message);
    this.name = "RunnerError";
    this.argv = argv;
    this.kind = kind;
    this.cause = cause;
    this.host = host;
  }
}

/** The one spawn failure a stranger's box produces: no such binary. Bun says
 * ENOENT / "Executable not found in $PATH", carried as LocalRunner's `cause`. */
export function isMissingExecutable(err: unknown): boolean {
  if (!(err instanceof RunnerError) || err.kind !== "spawn") return false;
  const cause = err.cause as { code?: unknown; message?: unknown } | null | undefined;
  if (cause?.code === "ENOENT") return true;
  return typeof cause?.message === "string" && cause.message.includes("Executable not found");
}

/** The box a run never reached, else null: an unreachable host answered
 * nothing, so nothing downstream may read its exit code as "no". */
export function unreachableHost(err: unknown): string | null {
  if (!(err instanceof RunnerError) || err.kind !== "unreachable") return null;
  return err.host ?? null;
}
