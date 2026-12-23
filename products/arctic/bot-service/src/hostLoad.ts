import { readFileSync } from "node:fs";
import os from "node:os";

/**
 * Lets the app decide whether the box has room for another call (lib/bot/admission.ts). Read from /proc, which
 * a container shares with its host, so the numbers are the whole box's.
 */
export interface HostLoad {
  /** GB of 10^9 bytes; null where /proc/meminfo is unreadable. */
  memAvailableGb: number | null;
  /** Share of the last 10 s some task waited for a CPU, 0 to 100; null without PSI. */
  cpuPressure: number | null;
  load1: number;
  cpus: number;
}

/** `MemAvailable: 12345 kB`. */
function parseMemAvailableGb(meminfo: string | null): number | null {
  const m = /^MemAvailable:\s+(\d+)\s+kB/m.exec(meminfo ?? "");
  return m ? Math.round((Number(m[1]) * 1024) / 1e7) / 100 : null;
}

/** `some avg10=12.34 avg60=… total=…`. */
function parseCpuPressure(text: string | null): number | null {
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
