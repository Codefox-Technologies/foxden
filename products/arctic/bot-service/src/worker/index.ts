import { makeCallbacks } from "../callbacks.js";
import { classifyJoinFailure } from "./failureCode.js";
import {
  TERMINAL_STATUSES,
  type BotSpec,
  type CameraBeatFn,
  type RecordingControlFn,
  type WorkerCallbacks,
  type WorkerStatus,
} from "../types.js";

/**
 * A healthy app takes them in milliseconds; this bounds the wait on one that is restarting, while the bot
 * still holds its slot.
 */
const FLUSH_MS = 30_000;

/**
 * `onReported` hears every status as it went to the app, code and reason included: finishedOutcomes.ts keeps
 * the end for a late status poll.
 */
export async function runWorker(
  spec: BotSpec,
  signal: AbortSignal,
  onStatus: (s: WorkerStatus) => void,
  onRecordingControl?: (control: RecordingControlFn) => void,
  onCameraBeat?: (fire: CameraBeatFn) => void,
  onCaptureStopped?: (at: number) => void,
  onReported?: (...report: Parameters<WorkerCallbacks["status"]>) => void
): Promise<void> {
  // Spread, not listed, so a callback added to makeCallbacks reaches the worker without an edit here.
  const base = makeCallbacks(spec.callbackUrl, spec.botId, spec.callbackSecret, spec.callbackHost);
  // What no error message says: "could not join" and "joined and then died" need different fixes.
  let joined = false;
  // Held until after the flush: until then the bot counts as active, and the updater holds a deploy while any
  // bot is, so its last lines and its "done" are not lost.
  let terminal: WorkerStatus | null = null;
  const cb: WorkerCallbacks = {
    ...base,
    status: async (s, reason, code) => {
      if (s === "in_call" || s === "recording") joined = true;
      if (TERMINAL_STATUSES.has(s)) terminal = s;
      else onStatus(s);
      await base.status(s, reason, code);
      onReported?.(s, reason, code);
    },
    onRecordingControl,
    onCameraBeat,
    onCaptureStopped,
  };

  try {
    const { runRealWorker } = await import("./real.js");
    await runRealWorker(spec, cb, signal);
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    console.error(`[${spec.botId}] worker error:`, raw);
    // Clamped, because raw errors can be long. The code is classified from the unclamped message (failureCode.ts).
    await cb.status("failed", raw.slice(0, 300), joined ? "capture_failed" : classifyJoinFailure(raw));
  } finally {
    // Counts only, so this line is safe in the logs.
    const stats = await base.flush?.(FLUSH_MS);
    if (stats) console.log(`[${spec.botId}] [outbox] ${JSON.stringify(stats)}`);
    if (terminal) onStatus(terminal);
  }
}
