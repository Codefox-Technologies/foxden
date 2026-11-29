import { readFileSync } from "node:fs";
import os from "node:os";

/**
 * This host's live load, reported on /health so the app can decide whether
 * the box has room for one more call (lib/bot/admission.ts) rather than
 * trusting a fixed replica count. A call with no incoming video costs a fifth
 * of one with video (RUNBOOK §3), so how many fit depends on the calls, not
 * the box alone.
 *
 * Read from /proc, which a container shares with its host: MemAvailable and
 * the CPU pressure are the whole box's, which is what every bot on it shares.
 */
export interface HostLoad {
  /** MemAvailable in GB (10^9 bytes); null where /proc/meminfo is unreadable. */
  memAvailableGb: number | null;
  /** Share of the last 10 s some task waited for a CPU, 0 to 100 (PSI); null without PSI. */
  cpuPressure: number | null;
  /** The 1-minute load average, and the CPUs it is measured against. */
  load1: number;
  cpus: number;
}

/** `MemAvailable:  12345 kB` from /proc/meminfo, as GB to two places. */
export function parseMemAvailableGb(meminfo: string | null): number | null {
  const m = /^MemAvailable:\s+(\d+)\s+kB/m.exec(meminfo ?? "");
  return m ? Math.round((Number(m[1]) * 1024) / 1e7) / 100 : null;
}

/** `some avg10=12.34 avg60=… total=…` from /proc/pressure/cpu. */
export function parseCpuPressure(text: string | null): number | null {
  const m = /^some avg10=([\d.]+)/m.exec(text ?? "");
  return m ? Number(m[1]) : null;
}

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

export function readHostLoad(read: (path: string) => string | null = readOrNull): HostLoad {
  return {
    memAvailableGb: parseMemAvailableGb(read("/proc/meminfo")),
    cpuPressure: parseCpuPressure(read("/proc/pressure/cpu")),
    load1: Math.round(os.loadavg()[0]! * 100) / 100,
    cpus: os.availableParallelism(),
  };
}
