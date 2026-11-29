import { makeCallbacks } from "../callbacks.js";
import { classifyJoinFailure } from "./failureCode.js";
import {
  TERMINAL_STATUSES,
  type BotSpec,
  type CameraBeatFn,
  type CameraPresentationControl,
  type RecordingControlFn,
  type WorkerCallbacks,
  type WorkerStatus,
} from "../types.js";

/**
 * How long a finished worker waits for its queued callbacks to reach the app.
 * A healthy app takes them in milliseconds; this bounds the wait on one that
 * is restarting or erroring, during which the bot still holds its slot.
 */
const FLUSH_MS = 30_000;

/**
 * Run one meeting end-to-end in the real worker (headful Chromium).
 *
 * `onRecordingControl` (optional) receives the recorder toggle once the worker
 * is in-call, so the server can wire the UI's start/stop-recording button to it.
 * `onCameraBeat` (optional) likewise receives the tile's beat trigger, which
 * POST /debug/camera-beat replays on demand.
 * `onCameraPresent` (optional) receives the targeted presentation control, on
 * the boxes where that default-off primitive is enabled at all.
 * `onCaptureStopped` (optional) hears when audio capture stopped on its own,
 * and `onReported` (optional) every status as it went to the app, failure code
 * and reason included: the orchestrator keeps the end for a status poll that
 * comes after the bot has left its registry (finishedOutcomes.ts).
 */
export async function runWorker(
  spec: BotSpec,
  signal: AbortSignal,
  onStatus: (s: WorkerStatus) => void,
  onRecordingControl?: (control: RecordingControlFn) => void,
  onCameraBeat?: (fire: CameraBeatFn) => void,
  onCameraPresent?: (control: CameraPresentationControl) => void,
  onCaptureStopped?: (at: number) => void,
  onReported?: (...report: Parameters<WorkerCallbacks["status"]>) => void
): Promise<void> {
  // Wrap callbacks so every status report also updates the orchestrator handle.
  // Spread, not listed: a callback added to makeCallbacks reaches the worker
  // without a second edit here (`notice` once did not, and no meeting ever
  // recorded whether its recording notice was posted).
  const base = makeCallbacks(spec.callbackUrl, spec.botId);
  // Did this bot ever get INTO the call? It is the one thing the classifier
  // cannot read off an error message, and it is the split that matters most:
  // "the bot could not join" and "the bot joined and then died" are different
  // problems with different fixes.
  let joined = false;
  // A terminal status reaches the orchestrator only after the flush below.
  // Until then the bot still counts as active on /health, and the updater
  // holds a deploy while any bot is active, so a deploy cannot recreate this
  // container while its last lines and its "done" are still queued.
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
    onCameraPresent,
    onCaptureStopped,
  };

  try {
    const { runRealWorker } = await import("./real.js");
    await runRealWorker(spec, cb, signal);
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    console.error(`[${spec.botId}] worker error:`, raw);
    // Surface the human reason to the app so the meeting shows *why* it failed —
    // clamped, since raw Playwright/network errors can be long, noisy dumps.
    // The code is classified from the UNCLAMPED message (see failureCode.ts).
    await cb.status("failed", raw.slice(0, 300), joined ? "capture_failed" : classifyJoinFailure(raw));
  } finally {
    // Counts only (outbox.ts), so this line is safe in the logs. Anything
    // still queued after the wait keeps retrying until the outbox gives up.
    const stats = await base.flush?.(FLUSH_MS);
    if (stats) console.log(`[${spec.botId}] [outbox] ${JSON.stringify(stats)}`);
    if (terminal) onStatus(terminal);
  }
}
