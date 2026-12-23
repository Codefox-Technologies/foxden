import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";
import { newRecordingId } from "./record.js";

/**
 * One FLAC of the whole call, for the re-transcribe pass after it ends. A second ffmpeg on the same sink
 * monitor, sharing nothing with the chunk recorder (worker/audio.ts), so a crash in either costs only itself.
 * 40 to 70 MB an hour, deleted after the pass succeeds or with the meeting.
 */

interface FullAudioFile {
  path: string;
  sizeBytes: number;
  recordingId: string;
  /** Bot clock, ISO. */
  startedAt: string;
  /**
   * The worker subtracts the chunk recorder's captureStartMs to get the skew the app shifts re-transcribed times
   * by.
   */
  startedAtMs: number;
  durationSec: number;
}

export interface FullAudioCapture {
  recordingId: string;
  /**
   * Idempotent; never rejects. SIGINT, so ffmpeg writes FLAC's STREAMINFO. Null when nothing usable was written,
   * and that file is deleted here; a published one is the app's to delete.
   */
  finalize: () => Promise<FullAudioFile | null>;
}

/** The one place this name is made; `GET /recordings/:id` resolves the same stem. */
function fullAudioFileName(botId: string, recordingId: string): string {
  return `${botId}-${recordingId}.flac`;
}

function fullAudioFfmpegArgs(sinkName: string, path: string): string[] {
  return [
    "-loglevel", "error",
    "-f", "pulse", "-i", `${sinkName}.monitor`,
    "-ac", "1", "-ar", "16000",
    "-f", "flac",
    "-y", path,
  ];
}

export function startFullAudioCapture(
  botId: string,
  sinkName: string,
  dir: string = config.recordingsDir,
): FullAudioCapture | null {
  if (!config.fullRetranscribe) return null;

  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    // No recordings volume means no capture: the bot runs on live chunks alone and the meeting has no
    // re-transcribe pass.
    console.error(
      `[${botId}] full-audio capture disabled: recordings dir ${dir} unavailable ` +
        `(${err instanceof Error ? err.message : err})`,
    );
    return null;
  }
  const recordingId = newRecordingId();
  const path = join(dir, fullAudioFileName(botId, recordingId));
  // As close to audio.ts's captureStartMs as spawn order allows: the chunk recorder starts first.
  const captureStartMs = Date.now();
  const startedAt = new Date(captureStartMs).toISOString();
  const ff: ChildProcess = spawn("ffmpeg", fullAudioFfmpegArgs(sinkName, path), {
    stdio: ["ignore", "ignore", "inherit"],
  });

  let exited = false;
  let stopRequested = false;
  ff.on("error", (err) => {
    console.error(`[${botId}] full-audio capture ffmpeg failed:`, err instanceof Error ? err.message : err);
  });
  ff.on("exit", (code, signal) => {
    exited = true;
    if (stopRequested) return;
    console.error(
      `[${botId}] full-audio capture ffmpeg exited unexpectedly (code=${code}, signal=${signal}) ` +
        `; no full recording for the re-transcribe pass`,
    );
  });

  let finalizing: Promise<FullAudioFile | null> | null = null;
  const finalize = (): Promise<FullAudioFile | null> => {
    if (finalizing) return finalizing;
    stopRequested = true;
    finalizing = new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        let file: FullAudioFile | null = null;
        try {
          const s = statSync(path);
          const durationSec = Math.max(1, Math.round((Date.now() - captureStartMs) / 1000));
          if (s.size > 0) {
            file = {
              path,
              sizeBytes: s.size,
              recordingId,
              startedAt,
              startedAtMs: captureStartMs,
              durationSec,
            };
          }
        } catch {
          /* never wrote anything */
        }
        if (!file) rmSync(path, { force: true });
        resolve(file);
      };
      // ffmpeg may have died already, and then no exit event comes.
      if (exited) return finish();
      ff.once("exit", finish);
      try {
        ff.kill("SIGINT"); // SIGINT lets ffmpeg finalize the container.
      } catch {
        finish();
      }
      // A stuck ffmpeg must never hold up teardown.
      const t = setTimeout(() => {
        try {
          ff.kill("SIGKILL");
        } catch {
          /* already gone */
        }
        finish();
      }, 10_000);
      t.unref?.();
    });
    return finalizing;
  };

  return { recordingId, finalize };
}
