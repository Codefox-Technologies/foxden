import type { WorkerStatus } from "./types.js";
import type { BotFailureCode } from "./worker/failureCode.js";

/**
 * Kept after the registry entry goes, so the app's reaper (lib/bot-reaper.ts) can apply the bot's own code and
 * reason when its status callback was lost. The 404's `error` stays "Not found" for apps that do not know
 * `ended`.
 */
export interface FinishedOutcome {
  status: "done" | "failed";
  code?: BotFailureCode;
  reason?: string;
  /** Epoch ms. */
  endedAt: number;
  /**
   * When audio capture stopped by itself mid-call (epoch ms); nothing after it was recorded. Absent when capture
   * ran to the end.
   */
  captureStoppedAt?: number;
}

/** The reaper confirms a 404 within minutes, so an hour is ample. */
const FINISHED_TTL_MS = 60 * 60_000;
/** A bound on memory. */
const FINISHED_MAX = 200;

export interface FinishedOutcomes {
  remember(botId: string, outcome: FinishedOutcome): void;
  get(botId: string): FinishedOutcome | undefined;
  readonly size: number;
}

export function createFinishedOutcomes(
  opts: { ttlMs?: number; max?: number; now?: () => number } = {},
): FinishedOutcomes {
  const ttlMs = opts.ttlMs ?? FINISHED_TTL_MS;
  const max = opts.max ?? FINISHED_MAX;
  const now = opts.now ?? Date.now;
  const entries = new Map<string, { outcome: FinishedOutcome; at: number }>();

  const sweep = (t: number) => {
    for (const [id, e] of entries) {
      if (entries.size <= max && t - e.at < ttlMs) break;
      entries.delete(id);
    }
  };

  return {
    remember(botId, outcome) {
      const t = now();
      entries.delete(botId);
      entries.set(botId, { outcome, at: t });
      sweep(t);
    },
    get(botId) {
      const e = entries.get(botId);
      if (!e) return undefined;
      if (now() - e.at >= ttlMs) {
        entries.delete(botId);
        return undefined;
      }
      return e.outcome;
    },
    get size() {
      return entries.size;
    },
  };
}

/**
 * Only a terminal status the worker itself reported counts. A worker that settled without one is marked failed
 * to free its slot, but the reaper's `capture_interrupted` describes that better than a guessed code.
 */
export function createEndRecorder(now: () => number = Date.now) {
  let end: Pick<FinishedOutcome, "status" | "endedAt"> | null = null;
  let failure: Pick<FinishedOutcome, "code" | "reason"> = {};
  let captureStoppedAt: number | undefined;
  return {
    reported(status: WorkerStatus, reason?: string, code?: BotFailureCode): void {
      if (status !== "done" && status !== "failed") return;
      end = { status, endedAt: now() };
      failure = status === "failed" ? { ...(code ? { code } : {}), ...(reason ? { reason } : {}) } : {};
    },
    captureStopped(at: number): void {
      captureStoppedAt ??= at;
    },
    outcome(): FinishedOutcome | null {
      if (!end) return null;
      return { ...end, ...failure, ...(captureStoppedAt !== undefined ? { captureStoppedAt } : {}) };
    },
  };
}

/**
 * `error` must stay exactly "Not found": the app's probe (lib/bot.ts probeBot) uses it to tell a registry miss
 * from a proxy's 404.
 */
export function registryMiss(ended?: FinishedOutcome): { error: "Not found"; ended?: FinishedOutcome } {
  return ended ? { error: "Not found", ended } : { error: "Not found" };
}
