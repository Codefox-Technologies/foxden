/**
 * Run one call with both streams captured (the shared `captureConsole`), and
 * hand back its result beside what it wrote. The `finally` lives here, so a
 * test in this form cannot leave the writes swapped after a throw.
 */
import { afterEach, beforeEach } from "bun:test";
import { captureConsole } from "./capture.ts";

const SGR = /\x1b\[[0-9;]*m/g;

/** The visible text: SGR colour stripped, everything else kept. */
export const plain = (s: string | readonly string[]): string =>
  (typeof s === "string" ? s : s.join("")).replace(SGR, "");

export interface Ran<T> {
  code: T;
  out: string;
  err: string;
  /** stdout then stderr, as one text to search. */
  all: string;
}

export async function runCaptured<T>(fn: () => T | Promise<T>, opts: { eol?: boolean } = {}): Promise<Ran<T>> {
  const c = captureConsole(opts);
  try {
    const code = await fn();
    const out = c.out.join("");
    const err = c.err.join("");
    return { code, out, err, all: out + err };
  } finally {
    c.restore();
  }
}

/**
 * Pin `process.platform` (`null` leaves it) and any `process.env` keys (`undefined` deletes one)
 * for every test in the enclosing `describe`, put back after each. For the paths
 * with no deps seam, where `main` reads the process itself: an unpinned laptop
 * refusal never fires on a Linux runner, so the test passes with its fix reverted.
 */
export function pinProcess(platform: NodeJS.Platform | null, env: Record<string, string | undefined> = {}): void {
  const realPlatform = process.platform;
  const realEnv = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const apply = (p: NodeJS.Platform | null, vars: Record<string, string | undefined>) => {
    if (p !== null) Object.defineProperty(process, "platform", { value: p, configurable: true });
    for (const [k, v] of Object.entries(vars)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  beforeEach(() => apply(platform, env));
  afterEach(() => apply(realPlatform, realEnv));
}
