import { readFileSync } from "node:fs";
import os from "node:os";
import type { HostResources } from "./capacity";

/**
 * In Docker `os.cpus()` and `os.totalmem()` report the host, so a tighter cgroup v2 limit wins when one is
 * set.
 */
export interface HostCapacity extends HostResources {
  source: { cpus: "cgroup" | "host"; memory: "cgroup" | "host" };
}

/** "<quota> <period>" or "max <period>". Null when unlimited. */
function parseCpuMax(text: string | null): number | null {
  const [quota, period] = (text ?? "").trim().split(/\s+/);
  const q = Number(quota);
  const p = Number(period);
  if (!quota || quota === "max" || !Number.isFinite(q) || !Number.isFinite(p) || q <= 0 || p <= 0) {
    return null;
  }
  return q / p;
}

/** A byte count or "max". Null when unlimited. */
function parseMemoryMax(text: string | null): number | null {
  const t = (text ?? "").trim();
  if (!t || t === "max") return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function resolveHostCapacity(input: {
  cpuMax: string | null;
  memoryMax: string | null;
  hostCpus: number;
  hostMemoryBytes: number;
}): HostCapacity {
  const cpuLimit = parseCpuMax(input.cpuMax);
  const memLimit = parseMemoryMax(input.memoryMax);
  const cpuFromCgroup = cpuLimit !== null && cpuLimit < input.hostCpus;
  const memFromCgroup = memLimit !== null && memLimit < input.hostMemoryBytes;
  const bytes = memFromCgroup ? memLimit : input.hostMemoryBytes;
  return {
    cpus: cpuFromCgroup ? Math.round(cpuLimit * 100) / 100 : input.hostCpus,
    memoryGb: Math.round((bytes / 1e9) * 100) / 100,
    source: { cpus: cpuFromCgroup ? "cgroup" : "host", memory: memFromCgroup ? "cgroup" : "host" },
  };
}

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null; // cgroup v1, not Linux, or not mounted: use the host.
  }
}

export function readHostCapacity(read: (path: string) => string | null = readOrNull): HostCapacity {
  return resolveHostCapacity({
    cpuMax: read("/sys/fs/cgroup/cpu.max"),
    memoryMax: read("/sys/fs/cgroup/memory.max"),
    hostCpus: os.availableParallelism(),
    hostMemoryBytes: os.totalmem(),
  });
}
