/**
 * The I/O scaffolding the connect/config/mcp/auth command tests share: a run's
 * two streams captured as text, a terminal faked for the length of a call, and
 * the `RunResult` / ssh-runner shapes those tests script a box with.
 */
import type { CommandRunner, RunOptions, RunResult } from "../../src/ports/runner.ts";
import { captureConsole, captureStderr, captureStdout } from "./capture.ts";

/** SGR stripped. */
export const plain = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, "");

export const res = (stdout = "", code = 0, stderr = ""): RunResult => ({ code, stdout, stderr });
export const OK: RunResult = res();
export const NO: RunResult = res("", 1);

export interface Captured<T> {
  value: T;
  /** stderr, SGR stripped. */
  err: string;
  /** stdout, SGR stripped. */
  out: string;
}

/** Runs `fn` with stdout and stderr captured, restored on every path out. */
export async function captured<T>(fn: () => Promise<T>): Promise<Captured<T>> {
  const e = captureStderr();
  const o = captureStdout();
  try {
    const value = await fn();
    return { value, err: plain(e.chunks.join("")), out: plain(o.chunks.join("")) };
  } finally {
    o.restore();
    e.restore();
  }
}

export interface Logged<T> {
  value: T;
  /** Every stdout chunk (`console.log` line or write), as written. */
  lines: string[];
  /** stdout chunks joined by "\n", SGR stripped. */
  out: string;
  /** stderr chunks joined by "\n", SGR stripped. */
  err: string;
  /** stdout chunks joined as they stand: a `--json` document parses from this. */
  raw: string;
}

/** Runs `fn` under `captureConsole`, restored on every path out. */
export async function logged<T>(fn: () => Promise<T>): Promise<Logged<T>> {
  const c = captureConsole();
  try {
    const value = await fn();
    return { value, lines: [...c.out], out: plain(c.out.join("\n")), err: plain(c.err.join("\n")), raw: c.out.join("") };
  } finally {
    c.restore();
  }
}

/** Starts a capture, runs `fn` with it live, and restores it on every path out;
 * the capture (its arrays still readable) is the result. */
export async function during<C extends { restore: () => void }>(start: () => C, fn: (c: C) => Promise<unknown>): Promise<C> {
  const c = start();
  try {
    await fn(c);
    return c;
  } finally {
    c.restore();
  }
}

/** Runs `fn` with stdin and stdout reporting a terminal (capabilities read both). */
export async function withTTY<T>(fn: () => Promise<T>): Promise<T> {
  const was = [process.stdout.isTTY, process.stdin.isTTY];
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process.stdout, "isTTY", { value: was[0], configurable: true });
    Object.defineProperty(process.stdin, "isTTY", { value: was[1], configurable: true });
  }
}

/** A local runner answering ssh from a table keyed on the remote command (argv's last word). */
export function sshBox(answers: Record<string, RunResult>, fallback: RunResult = OK) {
  const calls: Array<{ argv: string[]; opts: RunOptions }> = [];
  const runner: CommandRunner = {
    async run(argv, opts = {}) {
      calls.push({ argv, opts });
      return answers[argv.at(-1)!] ?? fallback;
    },
  };
  return { runner, calls, remote: () => calls.map((c) => c.argv.at(-1)!) };
}
