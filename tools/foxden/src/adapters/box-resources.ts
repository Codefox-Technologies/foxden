/**
 * The box's CPU count, memory and free disk, read the one way doctor, init and
 * backup all need: `nproc`, `free -b` and `df -B1 --output=avail <dir>`, each
 * through the runner as an argv array. A field is null (unknown) when its
 * command failed, threw, or printed nothing numeric: blank output is "the probe
 * said nothing", never "zero", since `Number("")` is 0 and a box whose `df`
 * printed nothing would otherwise read as a full disk.
 * The parsers are pure and exported; `tests/unit/box-resources.test.ts` runs them.
 */
import type { CommandRunner, RunOptions } from "../ports/runner.ts";

export interface BoxReadings {
  nproc: number | null;
  ramBytes: number | null;
  diskAvailBytes: number | null;
}

/** A whole non-negative number, or null for blank or anything else. */
function wholeNumber(text: string | undefined): number | null {
  const s = text?.trim() ?? "";
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** `nproc` prints the count alone. */
export function parseNproc(stdout: string): number | null {
  return wholeNumber(stdout);
}

/** `free -b`: the second column of the `Mem:` row is total bytes. */
export function parseFreeTotalBytes(stdout: string): number | null {
  const memLine = stdout.split("\n").find((line) => line.startsWith("Mem:"));
  return memLine ? wholeNumber(memLine.trim().split(/\s+/)[1]) : null;
}

/** `df -B1 --output=avail`: a header, then the available bytes on the last line. */
export function parseDfAvailBytes(stdout: string): number | null {
  return wholeNumber(stdout.trim().split("\n").pop());
}

/** Stdout of a command that exited 0, or null when it failed or threw. */
async function stdoutOf(runner: CommandRunner, argv: string[], opts?: RunOptions): Promise<string | null> {
  try {
    const res = await (opts ? runner.run(argv, opts) : runner.run(argv));
    return res.code === 0 ? res.stdout : null;
  } catch {
    return null;
  }
}

export async function readNproc(runner: CommandRunner, opts?: RunOptions): Promise<number | null> {
  const out = await stdoutOf(runner, ["nproc"], opts);
  return out === null ? null : parseNproc(out);
}

export async function readRamBytes(runner: CommandRunner, opts?: RunOptions): Promise<number | null> {
  const out = await stdoutOf(runner, ["free", "-b"], opts);
  return out === null ? null : parseFreeTotalBytes(out);
}

export async function readDiskAvailBytes(runner: CommandRunner, dir: string, opts?: RunOptions): Promise<number | null> {
  const out = await stdoutOf(runner, ["df", "-B1", "--output=avail", dir], opts);
  return out === null ? null : parseDfAvailBytes(out);
}

/** `df -B1 --output=size,avail <dir>`: the disk's size and what is free on it, for how full it is; null when `df`
 * answered anything but those two numbers (a busybox `df` has no `--output`). */
export async function readDiskUse(runner: CommandRunner, dir: string, opts?: RunOptions): Promise<{ totalBytes: number; availBytes: number } | null> {
  const out = await stdoutOf(runner, ["df", "-B1", "--output=size,avail", dir], opts);
  const [size, avail] = (out?.trim().split("\n").pop() ?? "").trim().split(/\s+/);
  const totalBytes = wholeNumber(size);
  const availBytes = wholeNumber(avail);
  return totalBytes === null || availBytes === null || totalBytes === 0 ? null : { totalBytes, availBytes };
}

/** All three, one after another (`nproc`, `free`, `df`), with free disk read on `dir`. */
export async function readBoxResources(runner: CommandRunner, dir: string, opts?: RunOptions): Promise<BoxReadings> {
  const nproc = await readNproc(runner, opts);
  const ramBytes = await readRamBytes(runner, opts);
  const diskAvailBytes = await readDiskAvailBytes(runner, dir, opts);
  return { nproc, ramBytes, diskAvailBytes };
}
