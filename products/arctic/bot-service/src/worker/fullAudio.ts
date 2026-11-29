import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";
import { newRecordingId } from "./record.js";

/**
 * Continuous full-call audio capture, alongside the live chunk recorder
 * (worker/audio.ts). A SECOND ffmpeg process reads the same `${sinkName}.monitor`
 * and writes ONE lossless FLAC file (16 kHz mono) for the whole call, into the
 * recordings dir next to the video MP4s. Once the meeting ends, the app sends
 * this file to the STT server in one request: the server splits it on silence
 * (VAD) and decodes each piece with full context, which live 15 s chunks never
 * get, and the app replaces the live transcript with the better pass (ARC-165).
 *
 * A separate process, on purpose: it shares nothing with the chunk invocation,
 * not its flags, not its lifecycle, so the chunker can change under ARC-163
 * without touching this capture, and a crash in either costs only itself.
 *
 * The file is deleted after the app's pass succeeds (or when the meeting is
 * deleted); while the call runs it costs roughly 40-70 MB per hour of meeting
 * (16 kHz mono FLAC). This module only writes and finalizes it; publishing the
 * finished file to the app is the worker's job (worker/real.ts), through the
 * same outbox callbacks the video recordings use.
 */

export interface FullAudioFile {
  path: string;
  sizeBytes: number;
  /** The segment id: matches the `${botId}-${recordingId}.flac` on disk. */
  recordingId: string;
  /** ISO of when this capture began (bot clock), the file's own start. */
  startedAt: string;
  /** Wall-clock ms when this capture began. The worker subtracts the chunk
   * recorder's captureStartMs (worker/audio.ts) to get the skew between the
   * live transcript's timeline and this file's, which the app shifts
   * re-transcribed times by when it re-attributes speakers. */
  startedAtMs: number;
  /** Seconds of audio from capture start to finalize. */
  durationSec: number;
}

export interface FullAudioCapture {
  recordingId: string;
  /**
   * Stop and finalize. Memoized + idempotent: the first call SIGINTs ffmpeg (so
   * it patches FLAC's STREAMINFO), later calls await the same finalize. Resolves
   * to the finalized file, or null when nothing usable was written (ffmpeg never
   * started, or wrote nothing). Never rejects. The file stays on disk either
   * way; deleting an empty one is done here, a published one is the app's.
   */
  finalize: () => Promise<FullAudioFile | null>;
}

/** The on-disk file name for one full-call capture. Single-sourced so the
 * writer and every reader stay in lock-step; `GET /recordings/:id` resolves the
 * same stem the video segments use, with `.flac` as the container. */
export function fullAudioFileName(botId: string, recordingId: string): string {
  return `${botId}-${recordingId}.flac`;
}

/** ffmpeg argv for the full-call capture: the sink monitor → one FLAC, 16 kHz
 * mono, lossless. Pure so a test can pin the invocation. */
export function fullAudioFfmpegArgs(sinkName: string, path: string): string[] {
  return [
    "-loglevel", "error",
    "-f", "pulse", "-i", `${sinkName}.monitor`,
    "-ac", "1", "-ar", "16000",
    "-f", "flac",
    "-y", path,
  ];
}

export function startFullAudioCapture(botId: string, sinkName: string): FullAudioCapture | null {
  // The kill switch is the app's Settings → Install (BOT_FULL_RETRANSCRIBE),
  // handed over at boot like recordVideo. Default ON: without the file there is
  // no pass at all, and the file's disk cost is bounded (deleted after the pass).
  if (!config.fullRetranscribe) return null;

  try {
    mkdirSync(config.recordingsDir, { recursive: true });
  } catch (err) {
    // The recordings volume is where the capture writes, so an uncreatable one
    // (unmounted volume, a container without it) means no capture: this bot
    // runs the live chunk path alone and its meeting has no re-transcribe
    // pass, exactly as if the install had turned the pass off.
    console.error(
      `[${botId}] full-audio capture disabled: recordings dir ${config.recordingsDir} unavailable ` +
        `(${err instanceof Error ? err.message : err})`,
    );
    return null;
  }
  const recordingId = newRecordingId();
  const path = join(config.recordingsDir, fullAudioFileName(botId, recordingId));
  // Anchored like audio.ts's captureStartMs, and as close to it as spawn order
  // allows: the chunk recorder starts first, so the difference between the two
  // clocks is this process's start-up (milliseconds on a healthy box).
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
        // A zero-byte file (or a never-started one) is not a recording and has
        // no reader; leave no litter beside the recordings that do exist.
        if (!file) rmSync(path, { force: true });
        resolve(file);
      };
      // ffmpeg may already have died on its own; no exit event is coming.
      if (exited) return finish();
      ff.once("exit", finish);
      try {
        ff.kill("SIGINT"); // graceful: ffmpeg finalizes the container
      } catch {
        finish();
      }
      // Backstop: never let a stuck ffmpeg hold up the worker's teardown.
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
