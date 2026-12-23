import { BOT_COST } from "./capacity";

/**
 * The replica count is a ceiling; this decides from the box's live load (bot-service/src/hostLoad.ts), because
 * a call without incoming video costs about a fifth of one with it. Without room the meeting stays scheduled
 * and is retried, as when every bot is busy (BotCapacityError).
 */
export interface HostLoad {
  memAvailableGb: number | null;
  cpuPressure: number | null;
  load1: number;
  cpus: number;
}

export const ADMISSION = {
  minMemAvailableGb: BOT_COST.perBot.ramGb,
  /** A share of the last 10 s, in percent. */
  maxCpuPressure: 40,
  /** Where the kernel reports no CPU pressure. */
  minFreeCores: 0.5,
} as const;

export type Admission = { ok: true } | { ok: false; reason: string };

/** Null for a bot too old to send one. */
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
  // An older bot reports nothing: route anyway.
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

export interface RoomNow {
  /** Free slots, but no more than the free memory carries. */
  meetings: number;
  memAvailableGb: number | null;
  sentence: string;
}

/** Null from a bot too old to report its load. */
export function roomNow(load: HostLoad | null, freeSlots: number, limits: typeof ADMISSION = ADMISSION): RoomNow | null {
  if (load === null) return null;
  const verdict = admitsNewCall(load, limits);
  const mem = load.memAvailableGb === null ? null : Math.round(load.memAvailableGb * 10) / 10;
  const byMemory = load.memAvailableGb === null ? freeSlots : Math.floor(load.memAvailableGb / limits.minMemAvailableGb + 1e-9);
  const meetings = verdict.ok ? Math.max(0, Math.min(freeSlots, byMemory)) : 0;
  const memText = mem === null ? "" : `${mem} GB of memory free`;
  let sentence: string;
  if (!verdict.ok) {
    sentence = `Right now a new meeting would wait (${verdict.reason}) and start once the server has room.`;
  } else if (freeSlots === 0) {
    sentence = `Right now every bot is in a meeting${memText ? `, with ${memText}` : ""}.`;
  } else {
    sentence = `Right now the server has ${memText ? `${memText}: ` : "room for "}${meetings} more meeting${meetings === 1 ? "" : "s"}${memText ? " can start" : ""}.`;
  }
  return { meetings, memAvailableGb: mem, sentence };
}
