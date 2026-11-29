import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";

/**
 * Optional screen recording — the Loom-style meeting MP4. Grabs the bot's X
 * display (the live Chromium showing the call) and muxes it with the same
 * PulseAudio sink monitor the transcriber uses (everyone else's audio) into an
 * H.264/AAC MP4. One extra ffmpeg alongside audio.ts's; gated by BOT_RECORD_VIDEO.
 *
 * A call can produce MANY recordings — every "@arctic start recording" (or the
 * UI's record button, or the auto-start) opens a fresh SEGMENT. Each segment
 * gets its own `recordingId` and writes to its own `${botId}-${recordingId}.mp4`
 * so a later start never overwrites an earlier one; each finalized file is
 * published to the app as a separate recording (see real.ts).
 */

export interface RecordingResult {
  path: string;
  sizeBytes: number;
  /** The segment id — matches the `${botId}-${recordingId}.mp4` on disk. */
  recordingId: string;
}

/** A short, url/filename-safe id for one recording segment. */
export function newRecordingId(): string {
  return randomUUID().replace(/-/g, "").slice(0, 8);
}

/**
 * The on-disk file name for one segment. Single-sourced so the writer
 * (startScreenRecording) and any reader stay in lock-step. `GET /recordings/:id`
 * serves `${botId}-${recordingId}` verbatim, so the two must never drift.
 */
export function segmentFileName(botId: string, recordingId: string): string {
  return `${botId}-${recordingId}.mp4`;
}

export interface ScreenRecording {
  /**
   * Stop and finalize. Memoized + idempotent: the first call SIGINTs ffmpeg (so
   * it writes the MP4 trailer), later calls await the same finalize. Resolves to
   * the result, or null if nothing usable was written. Never rejects.
   */
  stop: () => Promise<RecordingResult | null>;
}

export function startScreenRecording(
  botId: string,
  display: string,
  sinkName: string,
  recordingId: string,
): ScreenRecording {
  mkdirSync(config.recordingsDir, { recursive: true });
  const path = join(config.recordingsDir, segmentFileName(botId, recordingId));
  // "1280x800x24" (Xvfb screen) → [1280, 800].
  const [w, h] = config.meetingScreen.split("x").slice(0, 2).map(Number);
  const videoSize = `${w}x${h}`;
  // Chromium chrome (tab strip + URL bar) sits at the top of the display and
  // shows up in the mp4 otherwise, because Playwright ignores `--kiosk` in
  // practice — see profile.ts. Crop it out server-side so the output is pure
  // page content regardless of what Chromium chose to render around it. The
  // yuv420p `-pix_fmt` requires even dimensions, so round the crop to be safe.
  const cropTop = Math.min(Math.max(0, config.videoCropTop), h - 2);
  const outH = h - cropTop;
  const evenH = outH - (outH % 2);
  const vfCrop = cropTop > 0 ? [`-vf`, `crop=${w}:${evenH}:0:${cropTop}`] : [];

  const ff = spawn(
    "ffmpeg",
    [
      "-loglevel", "error",
      "-f", "x11grab", "-video_size", videoSize, "-framerate", String(config.videoFps), "-i", display,
      "-f", "pulse", "-i", `${sinkName}.monitor`,
      ...vfCrop,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", String(config.videoCrf), "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k",
      "-movflags", "+faststart", // move the moov atom to the front so the app can stream it
      "-y", path,
    ],
    { stdio: ["ignore", "ignore", "inherit"] }
  );

  let stopping: Promise<RecordingResult | null> | null = null;
  return {
    stop() {
      if (stopping) return stopping;
      stopping = new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          try {
            const s = statSync(path);
            resolve(s.size > 0 ? { path, sizeBytes: s.size, recordingId } : null);
          } catch {
            resolve(null);
          }
        };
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
      return stopping;
    },
  };
}
