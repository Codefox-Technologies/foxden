import type { WorkerStatus } from "./types.js";
import type { BotFailureCode } from "./worker/failureCode.js";

/**
 * How a finished bot ended, kept for a while after its registry entry goes.
 *
 * The app's lost-bot reaper (lib/bot-reaper.ts) settles a meeting whose bot
 * left the registry without its status callback landing. All a bare 404 can
 * tell it is "gone", so a bot that failed to join, said so, and lost that
 * callback to an app restart ends as `capture_interrupted` rather than as
 * `join_blocked`. Remembering the end lets GET /bots/:id answer the 404 with
 * the bot's own code and reason, and the reaper apply those instead.
 *
 * The 404 itself is unchanged (`error: "Not found"`), so an app that predates
 * `ended` still reads it as gone, and an app that knows `ended` reads a bot
 * that predates it exactly as before.
 */
export interface FinishedOutcome {
  status: "done" | "failed";
  /** The failure's code and reason as the status callback carried them. */
  code?: BotFailureCode;
  reason?: string;
  /** When the worker reported that status (epoch ms). */
  endedAt: number;
  /**
   * When audio capture stopped without being asked, mid-call (epoch ms). The
   * rest of that call recorded nothing. Absent when capture ran to the end.
   */
  captureStoppedAt?: number;
}

/** The reaper confirms a 404 within minutes; an hour is ample. */
export const FINISHED_TTL_MS = 60 * 60_000;
/** A bound on memory however many bots end inside one TTL. */
export const FINISHED_MAX = 200;

export interface FinishedOutcomes {
  remember(botId: string, outcome: FinishedOutcome): void;
  get(botId: string): FinishedOutcome | undefined;
  readonly size: number;
}

/**
 * The store: oldest first (a Map keeps insertion order), so expiry and the cap
 * both trim from the front. Each write sweeps, so the store never holds more
 * than `max` entries, and an expired one is never served.
 */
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
 * One bot's end, collected from what its worker reports (worker/index.ts):
 * every status, a failure's code and reason, and a capture that stopped on its
 * own. `outcome()` is what server.ts remembers when it drops the bot.
 *
 * Only a terminal status the worker itself reported counts. The orchestrator
 * also marks a worker that settled without one as failed, so its slot frees,
 * but that end never reached the app either, and the reaper's own reading of a
 * bare 404 (capture_interrupted) describes it better than a guessed code.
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
 * GET /bots/:id's answer for a bot that is not in the registry. `error` is the
 * registry's own miss, which the app's probe (lib/bot.ts probeBot) checks to
 * tell it from a proxy's 404, so it must stay exactly "Not found".
 */
export function registryMiss(ended?: FinishedOutcome): { error: "Not found"; ended?: FinishedOutcome } {
  return ended ? { error: "Not found", ended } : { error: "Not found" };
}
