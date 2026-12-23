import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { setPriority } from "node:os";
import { join } from "node:path";

/**
 * A process, not a worker thread: V8 ends the whole server when a thread runs out of memory in one string or
 * map, and ignores a thread's own limit under `--max-old-space-size`. Admin signs the whole suite in, so
 * nothing a script does may slow it, stop it or read from it.
 * The process has no environment, reads only its own code from disk, may not start another or open a
 * connection, yields the CPU to the server, is the first the kernel ends when memory is short, and is killed
 * at the deadline, at too much output or when its request is gone.
 * What it writes is untrusted: a line of JSON is a request that `answer` checks, and nothing else is believed.
 */

interface ShellJob {
  script: string;
  /** Path to text, written before the script starts. */
  files: Record<string, string>;
  roots: string[];
  commands: string[];
  /** Before `timeoutMs` kills it, so what it holds can still be saved. */
  scriptMs: number;
}

export interface ShellEnd {
  stdout: string;
  stderr: string;
  exitCode: number;
}

type ShellAnswer = (message: Record<string, unknown>) => Promise<Record<string, unknown>>;

const SHELL_OUTPUT_CHARS = 50_000;
/** V8's old space. With its code and buffers a script stays under `SHELL_MEMORY_MB`. */
const HEAP_MB = 128;
/** The suite's memory budget (`packages/suite/programs.json`) counts it. */
export const SHELL_MEMORY_MB = 200;
/**
 * V8 does not count a buffer's or WebAssembly's memory (`jq`), so the server looks at the process as the
 * kernel sees it.
 */
const KILL_MB = 300;
const LOOK_EVERY_MS = 100;
/** Held by the kernel: the last word on a process that outlives everything else. */
const CPU_SECONDS = 30;
/** A 1 MB file as base64 and its envelope. */
const LINE_MAX_BYTES = 3_000_000;
const TOTAL_MAX_BYTES = 64_000_000;

/** One file beside the standalone server (`scripts/build-shell.mjs`); in development and tests, the source. */
function childFile(): { file: string; reads: string[] } {
  const built = join(process.cwd(), "foxden-shell.mjs");
  if (existsSync(built)) return { file: built, reads: [built] };
  const source = join(process.cwd(), "src/suite-mcp/shell/child.mjs");
  return { file: source, reads: [join(process.cwd(), "src/suite-mcp/shell"), join(process.cwd(), "node_modules")] };
}

export async function runScript(job: ShellJob, answer: ShellAnswer, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<ShellEnd> {
  const { file, reads } = childFile();
  const child = spawn(
    "/bin/sh",
    [
      "-c",
      `ulimit -c 0; ulimit -t ${CPU_SECONDS}; echo 1000 > /proc/self/oom_score_adj; exec "$0" "$@"`,
      process.execPath,
      `--max-old-space-size=${HEAP_MB}`,
      "--max-semi-space-size=8",
      "--permission",
      ...reads.map((path) => `--allow-fs-read=${path}`),
      file,
    ],
    { env: {} as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "ignore"] },
  );
  let why: string | null = null;
  const kill = (reason: string) => {
    why ??= reason;
    child.kill("SIGKILL");
  };
  const timer = setTimeout(() => kill(`the script ran for ${Math.round(opts.timeoutMs / 1000)} seconds and was stopped`), opts.timeoutMs);
  const looking = setInterval(async () => {
    const pages = Number((await readFile(`/proc/${child.pid}/statm`, "utf8").catch(() => "")).split(" ")[1] ?? 0);
    if (pages * 4096 > KILL_MB * 1024 * 1024) kill("the script used too much memory and was stopped");
  }, LOOK_EVERY_MS);
  const abort = () => kill("the request was dropped");
  opts.signal?.addEventListener("abort", abort, { once: true });
  if (opts.signal?.aborted) abort();
  const closed = new Promise<void>((resolve) => {
    child.on("close", () => resolve());
    child.on("error", () => {
      why ??= "the shell could not be started";
      resolve();
    });
  });
  // A write to a process that has just been killed.
  child.stdin.on("error", () => {});
  const tell = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);

  let end: ShellEnd | null = null;
  try {
    if (child.pid) {
      try {
        setPriority(child.pid, 10);
      } catch {
        // Gone already, or not ours to lower.
      }
    }
    tell({ ...job, maxOutput: SHELL_OUTPUT_CHARS });
    let total = 0;
    let held: Buffer[] = [];
    // Nothing more is read while one request is being answered, so a script cannot get ahead of its checks.
    reading: for await (const chunk of child.stdout as AsyncIterable<Buffer>) {
      total += chunk.length;
      let from = 0;
      for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) {
        const line = Buffer.concat([...held, chunk.subarray(from, at)]).toString("utf8");
        held = [];
        from = at + 1;
        if (why) break reading;
        const message = parse(line);
        if (message?.op === "done") {
          end = {
            stdout: text(message.stdout, SHELL_OUTPUT_CHARS + 200),
            stderr: text(message.stderr, 10_000),
            exitCode: Number.isInteger(message.exitCode) ? (message.exitCode as number) : 1,
          };
          break reading;
        }
        if (!message || !Number.isSafeInteger(message.id)) {
          kill("the shell stopped making sense");
          break reading;
        }
        const reply = await Promise.race([answer(message), closed]);
        if (reply) tell({ ...reply, id: message.id });
      }
      held.push(chunk.subarray(from));
      if (total > TOTAL_MAX_BYTES || held.reduce((n, b) => n + b.length, 0) > LINE_MAX_BYTES) {
        kill("the script produced too much");
        break;
      }
    }
  } finally {
    clearTimeout(timer);
    clearInterval(looking);
    opts.signal?.removeEventListener("abort", abort);
    child.kill("SIGKILL");
    await closed;
  }
  return end ?? { stdout: "", stderr: `foxden_shell: ${why ?? "the script used too much memory or processor time and was stopped"}.\n`, exitCode: 137 };
}

function parse(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const text = (value: unknown, max: number): string => (typeof value === "string" ? value.slice(0, max) : "");
