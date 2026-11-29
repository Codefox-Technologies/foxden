/**
 * Per-meeting resource meter (#1462), read from the bot container's own cgroup
 * v2 files. One replica runs one meeting at a time, so while a meeting is live
 * the container's cgroup IS that meeting's cost: Chromium, ffmpeg, the demux
 * queue and this Node process together, which is what a capacity budget needs.
 * "Own" is resolved from /proc/self/cgroup (ownCgroupDir), never assumed to be
 * the mount's root: that is the container only under Docker's default private
 * cgroup namespace, and the whole host's hierarchy anywhere else.
 *
 * What it deliberately does not read:
 *  - memory.peak. The replica outlives its meetings, so that file is a lifetime
 *    high-water mark (the worst meeting this container ever ran), not this
 *    one's. Peaks here come from sampling memory.current instead, which can miss
 *    a spike shorter than one sample interval; that is the price of a number
 *    that belongs to this meeting.
 *  - process.cpuUsage(). That is Node alone, and Node is the cheap part.
 *
 * memory.stat's `anon` is reported beside memory.current because the latter
 * counts page cache, and the audio chunks and recordings this bot writes fill
 * page cache the kernel will happily give back. `anon` is the memory a box
 * cannot reclaim, so it is the closer answer to "how much RAM per bot".
 *
 * Everything here is best-effort: a meter must never be the reason a meeting
 * fails. Reads are synchronous (the files are a few hundred bytes from a pseudo
 * filesystem) and each one is wrapped; a reading that fails or does not parse is
 * skipped, and a process with no cgroup v2 directory of its own, or one with
 * no readable cpu.stat (macOS dev, cgroup v1), makes stop() return null rather
 * than a summary of zeros.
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

/** The value of `key` in a flat-keyed cgroup file (cpu.stat, memory.stat). */
function statKey(text: string | null, key: string): number | null {
  if (text === null) return null;
  for (const line of text.split("\n")) {
    const [k, v] = line.trim().split(/\s+/);
    if (k === key) return count(v);
  }
  return null;
}

/**
 * This process's cgroup v2 directory, from the `0::<path>` line of
 * /proc/self/cgroup. Under a private cgroup namespace the path is `/`, so this
 * is the mount itself; under `cgroupns: host`, or `npm run dev` on a cgroup v2
 * Linux host, it is the bot's own slice rather than the host's root, whose
 * cpu.stat would pass the whole box off as one meeting. Null without a `0::`
 * line (cgroup v1, macOS).
 */
export function ownCgroupDir(selfCgroup: string | null, mount = CGROUP_MOUNT): string | null {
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
  // Monotonic by default: a wall-clock step (NTP) mid-meeting would otherwise
  // bend wallSec and every window it touches.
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
  // Unreadable at start means this is not a cgroup v2 container (or not one we
  // can see into). Hand back a meter that does nothing rather than one that
  // samples a root it already failed to read.
  if (startUsec === null) return { stop: () => null };

  // The last good cpu reading. Each sample closes the window since it; a
  // sample whose cpu read fails leaves it in place, so the next window spans
  // the gap instead of being lost.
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
    // usage_usec only grows within one cgroup; a smaller value is a bad read.
    if (usec !== null && usec >= lastUsec && t > lastT) {
      // A window much shorter than the interval (in practice only the last
      // one, cut short by stop()) measures a burst, typically teardown, not
      // the sustained load this peak is for. It still counts toward cpuSec.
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
      // Best-effort: a failed sample is a missing point, never a crash.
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
        // Averaged over the span the cpu readings cover, which is wallSec
        // unless the final read failed.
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

/**
 * One `[usage]` log line per meeting: key=value pairs, numbers only past the
 * bot id and platform, "n/a" where a reading never succeeded. MB are MiB.
 */
export function formatUsageLine(botId: string, platform: string, s: UsageSummary): string {
  const v = (n: number | null) => (n === null ? "n/a" : String(n));
  return (
    `[usage] bot=${botId} platform=${platform}` +
    ` wallSec=${v(s.wallSec)} cpuSec=${v(s.cpuSec)} avgCores=${v(s.avgCores)}` +
    ` peakWindowCores=${v(s.peakWindowCores)} peakMemMb=${v(s.peakMemMb)}` +
    ` peakAnonMb=${v(s.peakAnonMb)} samples=${v(s.samples)}`
  );
}
