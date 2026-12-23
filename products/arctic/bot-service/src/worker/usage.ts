/**
 * What a meeting cost, from the container's own cgroup v2 files: one replica runs one meeting at a time. Not
 * memory.peak, which covers every meeting the container ever ran, so peaks are sampled. `anon` is reported
 * beside memory.current, because that also counts page cache the kernel gives back.
 * A meter must never make a meeting fail: a reading that fails is skipped, and without cgroup v2 stop()
 * returns null.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface UsageSummary {
  wallSec: number;
  cpuSec: number;
  avgCores: number;
  peakWindowCores: number | null;
  peakMemMb: number | null;
  peakAnonMb: number | null;
  samples: number;
}

export interface UsageMeter {
  stop(): UsageSummary | null;
}

const CGROUP_MOUNT = "/sys/fs/cgroup";
const SELF_CGROUP = "/proc/self/cgroup";
const DEFAULT_SAMPLE_MS = 15_000;
const MIB = 1024 * 1024;

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** A non-negative finite number, or null. Guards every value read from disk. */
function count(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function statKey(text: string | null, key: string): number | null {
  if (text === null) return null;
  for (const line of text.split("\n")) {
    const [k, v] = line.trim().split(/\s+/);
    if (k === key) return count(v);
  }
  return null;
}

/**
 * From the `0::<path>` line, never assumed to be the mount's root: outside a private cgroup namespace that is
 * the whole host. Null on cgroup v1 or macOS.
 */
function ownCgroupDir(selfCgroup: string | null, mount = CGROUP_MOUNT): string | null {
  for (const line of selfCgroup?.split("\n") ?? []) {
    if (line.startsWith("0::")) return join(mount, line.slice(3).trim().replace(/^\/+/, ""));
  }
  return null;
}

function round(n: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

export function startUsageMeter(
  opts: { root?: string; sampleMs?: number; now?: () => number } = {},
): UsageMeter {
  const root = opts.root ?? ownCgroupDir(readText(SELF_CGROUP));
  if (root === null) return { stop: () => null };
  const sampleMs = opts.sampleMs ?? DEFAULT_SAMPLE_MS;
  // Monotonic, so a clock step mid-meeting does not bend the numbers.
  const now = opts.now ?? (() => performance.now());

  const readCpuUsec = () => statKey(readText(join(root, "cpu.stat")), "usage_usec");

  let startT = 0;
  let startUsec: number | null = null;
  try {
    startT = now();
    startUsec = readCpuUsec();
  } catch {
    startUsec = null;
  }
  // Not a cgroup v2 container: a meter that does nothing.
  if (startUsec === null) return { stop: () => null };

  // A sample whose cpu read fails leaves this in place, so the next window spans the gap.
  let lastT = startT;
  let lastUsec = startUsec;
  let peakWindowCores: number | null = null;
  let peakMemBytes: number | null = null;
  let peakAnonBytes: number | null = null;
  let samples = 0;
  let stopped = false;

  const sample = () => {
    samples += 1;
    const t = now();

    const usec = readCpuUsec();
    // usage_usec only grows, so a smaller value is a bad read.
    if (usec !== null && usec >= lastUsec && t > lastT) {
      // A window much shorter than the interval (the last one) measures a burst, not sustained load. It still counts
      // toward cpuSec.
      if (t - lastT >= sampleMs / 2) {
        const cores = (usec - lastUsec) / 1000 / (t - lastT);
        peakWindowCores = Math.max(peakWindowCores ?? 0, cores);
      }
      lastT = t;
      lastUsec = usec;
    }

    const mem = count(readText(join(root, "memory.current"))?.trim());
    if (mem !== null) peakMemBytes = Math.max(peakMemBytes ?? 0, mem);

    const anon = statKey(readText(join(root, "memory.stat")), "anon");
    if (anon !== null) peakAnonBytes = Math.max(peakAnonBytes ?? 0, anon);
  };

  const timer = setInterval(() => {
    try {
      sample();
    } catch {
      // A failed sample is a missing point, never a crash.
    }
  }, sampleMs);
  timer.unref?.();

  return {
    stop() {
      if (stopped) return null;
      stopped = true;
      clearInterval(timer);
      try {
        sample();
        const wallSec = Math.max(0, (now() - startT) / 1000);
        const cpuSec = (lastUsec - startUsec) / 1e6;
        // wallSec, unless the final read failed.
        const cpuSpanSec = (lastT - startT) / 1000;
        return {
          wallSec: round(wallSec, 1),
          cpuSec: round(cpuSec, 1),
          avgCores: cpuSpanSec > 0 ? round(cpuSec / cpuSpanSec, 2) : 0,
          peakWindowCores: peakWindowCores === null ? null : round(peakWindowCores, 2),
          peakMemMb: peakMemBytes === null ? null : Math.round(peakMemBytes / MIB),
          peakAnonMb: peakAnonBytes === null ? null : Math.round(peakAnonBytes / MIB),
          samples,
        };
      } catch {
        return null;
      }
    },
  };
}

/** Numbers only after the bot id and platform; MB are MiB. */
export function formatUsageLine(botId: string, platform: string, s: UsageSummary): string {
  const v = (n: number | null) => (n === null ? "n/a" : String(n));
  return (
    `[usage] bot=${botId} platform=${platform}` +
    ` wallSec=${v(s.wallSec)} cpuSec=${v(s.cpuSec)} avgCores=${v(s.avgCores)}` +
    ` peakWindowCores=${v(s.peakWindowCores)} peakMemMb=${v(s.peakMemMb)}` +
    ` peakAnonMb=${v(s.peakAnonMb)} samples=${v(s.samples)}`
  );
}
