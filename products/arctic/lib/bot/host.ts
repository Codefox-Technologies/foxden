import { readFileSync } from "node:fs";
import os from "node:os";
import type { HostResources } from "./capacity";

/**
 * The CPU and memory this container may actually use.
 *
 * Inside Docker, `os.cpus()` and `os.totalmem()` report the host, not a limit
 * set on the container, so a cgroup v2 limit (`cpu.max`, `memory.max`) wins
 * when one is set and is tighter than the host. The shipped compose file sets
 * none, so on a stock install this is the whole box — which is what the bots,
 * running in their own containers beside this one, share.
 */
export interface HostCapacity extends HostResources {
  /** Where each figure came from: a cgroup limit, or the host it runs on. */
  source: { cpus: "cgroup" | "host"; memory: "cgroup" | "host" };
}

/** `cpu.max` is "<quota> <period>" or "max <period>". Cores, or null when unlimited. */
export function parseCpuMax(text: string | null): number | null {
  const [quota, period] = (text ?? "").trim().split(/\s+/);
  const q = Number(quota);
  const p = Number(period);
  if (!quota || quota === "max" || !Number.isFinite(q) || !Number.isFinite(p) || q <= 0 || p <= 0) {
    return null;
  }
  return q / p;
}

/** `memory.max` is a byte count or "max". Bytes, or null when unlimited. */
export function parseMemoryMax(text: string | null): number | null {
  const t = (text ?? "").trim();
  if (!t || t === "max") return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function resolveHostCapacity(input: {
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
    return null; // cgroup v1, not Linux, or not mounted: fall back to the host.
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
