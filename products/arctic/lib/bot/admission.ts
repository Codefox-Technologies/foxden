import { BOT_COST } from "./capacity";

/**
 * Whether a bot's host has room for one more call right now, from the live
 * load the bot reports on /health (bot-service/src/hostLoad.ts).
 *
 * The replica count caps how many calls a box can run at once; this decides
 * how many it should. A call with no incoming video costs about a fifth of one
 * with video (bot-service RUNBOOK §3), so a fixed count is either too few for
 * quiet calls or too many for busy ones. A box without room keeps the meeting
 * scheduled, and the next dispatch retries it, exactly as when every bot is in
 * a call (BotCapacityError).
 */
export interface HostLoad {
  memAvailableGb: number | null;
  cpuPressure: number | null;
  load1: number;
  cpus: number;
}

export const ADMISSION = {
  /** Memory a new call needs free on its host: BOT_COST's per-bot budget. */
  minMemAvailableGb: BOT_COST.perBot.ramGb,
  /** CPU pressure (share of the last 10 s some task waited for a CPU) at or above which a host takes no new call. */
  maxCpuPressure: 40,
  /** Where the kernel reports no pressure: cores free of the 1-minute load that a new call needs. */
  minFreeCores: 0.5,
} as const;

export type Admission = { ok: true } | { ok: false; reason: string };

/** Read a /health `load` field, or null for a bot too old to send one. */
export function parseHostLoad(value: unknown): HostLoad | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  const load1 = num(v.load1);
  const cpus = num(v.cpus);
  if (load1 === null || cpus === null || cpus <= 0) return null;
  return { memAvailableGb: num(v.memAvailableGb), cpuPressure: num(v.cpuPressure), load1, cpus };
}

export function admitsNewCall(load: HostLoad | null, limits: typeof ADMISSION = ADMISSION): Admission {
  // A bot from before this check reports nothing: route as before.
  if (load === null) return { ok: true };
  if (load.memAvailableGb !== null && load.memAvailableGb < limits.minMemAvailableGb) {
    return { ok: false, reason: `${load.memAvailableGb} GB of memory free, ${limits.minMemAvailableGb} GB needed` };
  }
  if (load.cpuPressure !== null) {
    return load.cpuPressure >= limits.maxCpuPressure
      ? { ok: false, reason: `CPU pressure ${load.cpuPressure}%, limit ${limits.maxCpuPressure}%` }
      : { ok: true };
  }
  const free = Math.round((load.cpus - load.load1) * 100) / 100;
  return free < limits.minFreeCores
    ? { ok: false, reason: `${free} of ${load.cpus} cores free, ${limits.minFreeCores} needed` }
    : { ok: true };
}
