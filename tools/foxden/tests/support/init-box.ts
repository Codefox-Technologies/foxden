/**
 * A fleet-tier Ubuntu box that passes every blocking check `foxden init` makes,
 * as a FakeRunner script: no Docker yet, no crontab, no sshd, ghcr reachable.
 * Anything not named below answers ok and empty.
 */
import type { ScriptEntry } from "./fake-runner.ts";
import { ok } from "./ops-box.ts";

const ONE_GB = 1024 ** 3;
const missing = (stderr: string) => ({ code: 1, stdout: "", stderr });

export interface InitBoxOptions {
  /** `id -u`; anything but "0" fails the `root` check. */
  uid?: string;
  /** Calls that fail with "boom", ahead of everything else. */
  fail?: (argv: string[]) => boolean;
  pullOutput?: string;
  /** The pull's output delivered mid-run, the way a streaming runner does. */
  pullChunks?: string[];
}

export function initBoxScript(opts: InitBoxOptions = {}): ScriptEntry[] {
  const entries: ScriptEntry[] = [];
  const on = (match: (argv: string[]) => boolean, result = ok(), chunks?: string[]) =>
    entries.push({ match: (a) => match(a) && !(opts.fail?.(a) ?? false), result, ...(chunks ? { chunks } : {}) });
  if (opts.fail) entries.push({ match: (a) => opts.fail!(a), result: { code: 1, stdout: "", stderr: "boom" } });
  on((a) => a[0] === "id", ok(`${opts.uid ?? "0"}\n`));
  on((a) => a[0] === "which", ok("/usr/bin/apt-get\n"));
  on((a) => a[0] === "uname" && a[1] === "-m", ok("x86_64\n"));
  on((a) => a[0] === "nproc", ok("8\n"));
  on((a) => a[0] === "free", ok(`Mem: ${16 * ONE_GB} 1 1\n`));
  on((a) => a[0] === "df", ok(`Avail\n${100 * ONE_GB}\n`));
  on((a) => a[0] === "ss", ok("State Recv-Q Send-Q Local Address:Port\n"));
  on((a) => a[0] === "docker" && a[1] === "--version", missing("not found"));
  on((a) => a[0] === "docker" && a[1] === "ps", missing("not found"));
  on((a) => a[0] === "crontab" && a[1] === "-l", missing("no crontab"));
  on((a) => a[0] === "sshd", missing("sshd: not found"));
  on((a) => a[0] === "curl", ok("-----BEGIN PGP PUBLIC KEY BLOCK-----\n"));
  on((a) => a[0] === "docker" && a[1] === "run", ok("$2a$14$abcdefghijklmnopqrstuv\n"));
  on((a) => a[0] === "docker" && a[1] === "compose" && a.includes("pull"), ok(opts.pullOutput ?? ""), opts.pullChunks);
  on(() => true);
  return entries;
}
