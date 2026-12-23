import { type CommandRunner, type RunOptions, type RunResult } from "../../src/ports/runner.ts";
import type { FileStat, FsPort } from "../../src/ports/fs.ts";

export interface RecordedCall {
  argv: string[];
  stdin?: string;
  env?: Record<string, string>;
  /** Recorded so a test can pin that a call which may stall carries one. */
  timeoutMs?: number;
}

export type ArgvMatcher = string[] | ((argv: string[]) => boolean);

export interface ScriptEntry {
  match: ArgvMatcher;
  result: RunResult;
  /** Streamed to `opts.onOutput` as stdout before the result resolves, so a
   * test can move the bar mid-run; `result.stdout` is unaffected. */
  chunks?: string[];
}

function matches(matcher: ArgvMatcher, argv: string[]): boolean {
  if (typeof matcher === "function") return matcher(argv);
  return matcher.length === argv.length && matcher.every((part, i) => part === argv[i]);
}

function describeMatcher(matcher: ArgvMatcher): string {
  return typeof matcher === "function" ? "<predicate>" : JSON.stringify(matcher);
}

/**
 * Scripted CommandRunner for tests — no Docker, no shell, no VPS.
 * Array matchers are consumed FIFO (assert a fixed sequence step by step);
 * function matchers never are (any `docker ps` returns X). An unmatched argv
 * throws naming itself, so a test never falls through to a real command.
 */
export class FakeRunner implements CommandRunner {
  private readonly script: ScriptEntry[];
  private readonly callLog: RecordedCall[] = [];

  constructor(script: ScriptEntry[] = []) {
    this.script = [...script];
  }

  get calls(): readonly RecordedCall[] {
    return this.callLog;
  }

  /** Asserts some recorded call matches, and returns it. */
  expectCall(matcher: ArgvMatcher): RecordedCall {
    const found = this.callLog.find((c) => matches(matcher, c.argv));
    if (!found) {
      const seen = this.callLog.map((c) => `  ${c.argv.join(" ")}`).join("\n");
      throw new Error(`expected a call matching ${describeMatcher(matcher)}, got:\n${seen}`);
    }
    return found;
  }

  async run(argv: string[], opts: RunOptions = {}): Promise<RunResult> {
    const idx = this.script.findIndex((e) => matches(e.match, argv));
    // Product resolution asks any box with a product missing what is running (`runningComposeProjects`): a read that
    // is no part of a command's own recorded sequence. Scripted, it is answered; unscripted, it answers "nothing".
    if (argv.at(-1)?.includes("com.docker.compose.project.working_dir")) return this.script[idx]?.result ?? { code: 1, stdout: "", stderr: "" };
    this.callLog.push({ argv, stdin: opts.stdin, env: opts.env, timeoutMs: opts.timeoutMs });

    if (idx === -1) {
      throw new Error(`FakeRunner: unstubbed command: ${JSON.stringify(argv)}`);
    }
    const entry = this.script[idx]!;
    if (typeof entry.match !== "function") {
      // One-shot: removed so a repeat is "unstubbed" rather than a replay.
      this.script.splice(idx, 1);
    }
    if (entry.chunks && opts.onOutput) {
      for (const chunk of entry.chunks) opts.onOutput(chunk, "stdout");
    }
    return entry.result;
  }
}

interface FakeEntry {
  content: string;
  /** Full `st_mode`, the way a real filesystem reports it — see `S_IFREG`. */
  mode: number;
  mtimeMs: number;
  uid: number;
}

// Regular-file bit: real `stat` reports `st_mode`, so 0600 is `0o100600`. The
// fake once stored bare perms, so `support-bundle` printed `600` in tests and
// `100600` on a box. Callers still pass `0o600`; OR'd here, once.
const S_IFREG = 0o100000;

/** Bare permission bits, the way a caller passes them, from a full mode. */
function permsOf(mode: number): number {
  return mode & 0o7777;
}

/** In-memory FsPort for tests — no real filesystem touched. */
export class FakeFs implements FsPort {
  private readonly files = new Map<string, FakeEntry>();
  private readonly dirs = new Set<string>(["/"]);
  readonly atomicWrites: string[] = [];
  readonly chmodCalls: { path: string; mode: number }[] = [];
  readonly unlinked: string[] = [];

  /** Seeds a file as if already on disk. `uid` defaults to 0 (root-owned, the
   * usual case); pass non-zero to model a file an unprivileged user planted. */
  seed(path: string, content: string, mode = 0o644, uid = 0): void {
    this.files.set(path, { content, mode: S_IFREG | permsOf(mode), mtimeMs: Date.now(), uid });
  }

  async unlink(path: string): Promise<void> {
    this.files.delete(path);
    this.binaries.delete(path);
    this.unlinked.push(path);
  }

  /** Bare permission bits (`0o600`), what a caller asked for; `stat()` is the
   * one that must look like a real filesystem. */
  modeOf(path: string): number | undefined {
    const entry = this.files.get(path);
    return entry === undefined ? undefined : permsOf(entry.mode);
  }

  async readFile(path: string): Promise<string> {
    const entry = this.files.get(path);
    if (!entry) throw new Error(`FakeFs: no such file: ${path}`);
    return entry.content;
  }

  async writeFile(path: string, content: string, mode = 0o644): Promise<void> {
    this.files.set(path, { content, mode: S_IFREG | permsOf(mode), mtimeMs: Date.now(), uid: 0 });
  }

  async writeFileAtomic(path: string, content: string, mode = 0o644): Promise<void> {
    this.atomicWrites.push(path);
    this.files.set(path, { content, mode: S_IFREG | permsOf(mode), mtimeMs: Date.now(), uid: 0 });
  }

  async rename(from: string, to: string): Promise<void> {
    const entry = this.files.get(from);
    if (!entry) throw new Error(`FakeFs: no such file: ${from}`);
    this.files.delete(from);
    this.files.set(to, entry);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path) || this.dirs.has(path);
  }

  async mkdir(path: string): Promise<void> {
    this.dirs.add(path);
  }

  async chmod(path: string, mode: number): Promise<void> {
    const entry = this.files.get(path);
    if (!entry) throw new Error(`FakeFs: no such file: ${path}`);
    entry.mode = S_IFREG | permsOf(mode);
    // A call log like FakeRunner.calls: what was asked for, not what is stored.
    this.chmodCalls.push({ path, mode });
  }

  /** The names directly under `path`: seeded files, and the directories that hold seeded files or were made. */
  async listDir(path: string): Promise<string[]> {
    const prefix = path.endsWith("/") ? path : `${path}/`;
    const names = new Set<string>();
    for (const p of [...this.files.keys(), ...this.dirs]) {
      if (p.startsWith(prefix) && p.length > prefix.length) names.add(p.slice(prefix.length).split("/")[0]!);
    }
    return [...names];
  }

  /** Bytes, for the one binary path (`foxden cloud`'s Terraform download): seeded with `seedBytes`. */
  private readonly binaries = new Map<string, { bytes: Uint8Array; mode: number }>();

  seedBytes(path: string, bytes: Uint8Array, mode = 0o644): void {
    this.binaries.set(path, { bytes, mode });
    this.files.set(path, { content: "", mode: S_IFREG | permsOf(mode), mtimeMs: Date.now(), uid: 0 });
  }

  bytesOf(path: string): Uint8Array | undefined {
    return this.binaries.get(path)?.bytes;
  }

  async readBytes(path: string): Promise<Uint8Array> {
    const entry = this.binaries.get(path);
    if (!entry) throw new Error(`FakeFs: no such binary file: ${path}`);
    return entry.bytes;
  }

  async writeBytesAtomic(path: string, content: Uint8Array, mode = 0o644): Promise<void> {
    this.atomicWrites.push(path);
    this.seedBytes(path, content, mode);
  }

  /** `mode` is the full `st_mode` (file-type bits included). Mask to compare. */
  async stat(path: string): Promise<FileStat> {
    const entry = this.files.get(path);
    if (!entry) throw new Error(`FakeFs: no such file: ${path}`);
    return { mtimeMs: entry.mtimeMs, mode: entry.mode, uid: entry.uid };
  }
}
