import os from "node:os";
import { statfs } from "node:fs/promises";

/**
 * The server this console runs on: processors, memory and disk, read from this process.
 *
 * The suite installs on one box, so what Admin's container sees of
 * the host is what every product shares: `/proc/meminfo` is not namespaced, and `/` is the disk Docker keeps its
 * data on. A field is null when its reading failed, never zero: a disk that could not be read is unknown, not full.
 */
export interface ServerResources {
  cpus: number | null;
  /** One-minute load average. */
  load: number | null;
  /** The one, five and fifteen minute load averages, when the system reports all three. */
  loads?: readonly [number, number, number] | null;
  memoryTotal: number | null;
  memoryUsed: number | null;
  diskTotal: number | null;
  diskUsed: number | null;
  uptimeSeconds: number | null;
}

export interface ServerProbe {
  cpus: () => number;
  load: () => number;
  loads?: () => number[];
  memoryTotal: () => number;
  memoryFree: () => number;
  uptime: () => number;
  disk: () => Promise<{ total: number; free: number }>;
}

const hostProbe: ServerProbe = {
  cpus: () => os.availableParallelism(),
  load: () => os.loadavg()[0] ?? Number.NaN,
  loads: () => os.loadavg(),
  memoryTotal: () => os.totalmem(),
  memoryFree: () => os.freemem(),
  uptime: () => os.uptime(),
  disk: async () => {
    const fs = await statfs("/");
    return { total: fs.blocks * fs.bsize, free: fs.bavail * fs.bsize };
  },
};

const positive = (read: () => number): number | null => {
  try {
    const n = read();
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
};

export async function readServerResources(probe: ServerProbe = hostProbe): Promise<ServerResources> {
  const memoryTotal = positive(probe.memoryTotal);
  const memoryFree = positive(probe.memoryFree);
  const disk = await probe.disk().catch(() => null);
  const diskTotal = disk && Number.isFinite(disk.total) && disk.total > 0 ? disk.total : null;
  let load: number | null = null;
  try {
    const n = probe.load();
    load = Number.isFinite(n) && n >= 0 ? n : null;
  } catch {
    load = null;
  }
  let loads: ServerResources["loads"] = null;
  try {
    const all = probe.loads?.() ?? [];
    if (all.length === 3 && all.every((n) => Number.isFinite(n) && n >= 0)) loads = [all[0]!, all[1]!, all[2]!];
  } catch {
    loads = null;
  }
  return {
    cpus: positive(probe.cpus),
    load,
    loads,
    memoryTotal,
    memoryUsed: memoryTotal !== null && memoryFree !== null ? Math.max(0, memoryTotal - memoryFree) : null,
    diskTotal,
    diskUsed: diskTotal !== null && disk && Number.isFinite(disk.free) ? Math.max(0, diskTotal - disk.free) : null,
    uptimeSeconds: positive(probe.uptime),
  };
}

/** Used as a whole percent of total, or null when either is unknown. */
export function usedPercent(used: number | null, total: number | null): number | null {
  return used === null || total === null || total <= 0 ? null : Math.min(100, Math.round((used / total) * 100));
}

/** When a reading needs a person: 90% full is a problem, 80% is worth a look. */
export function resourceTone(percent: number | null): "danger" | "warning" | "plain" {
  return percent === null ? "plain" : percent >= 90 ? "danger" : percent >= 80 ? "warning" : "plain";
}
