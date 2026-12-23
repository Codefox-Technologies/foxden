import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.js";

/**
 * The bot's display and the call's audio as an MP4, in segments: every start opens a new
 * `${botId}-${recordingId}.mp4`, so a later one never overwrites an earlier one.
 */

export interface RecordingResult {
  path: string;
  sizeBytes: number;
  recordingId: string;
}

export function newRecordingId(): string {
  return randomUUID().replace(/-/g, "").slice(0, 8);
}

/** The one place this name is made: `GET /recordings/:id` serves the same stem. */
export function segmentFileName(botId: string, recordingId: string): string {
  return `${botId}-${recordingId}.mp4`;
}

export interface ScreenRecording {
  /** SIGINT, so ffmpeg writes the MP4 trailer. Idempotent; never rejects. Null when nothing usable was written. */
  stop: () => Promise<RecordingResult | null>;
}

export function startScreenRecording(
  botId: string,
  display: string,
  sinkName: string,
  recordingId: string,
  dir: string = config.recordingsDir,
): ScreenRecording {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, segmentFileName(botId, recordingId));
  const [w, h] = config.meetingScreen.split("x").slice(0, 2).map(Number);
  const videoSize = `${w}x${h}`;
  // Playwright ignores `--kiosk`, so crop Chromium's own bars. yuv420p needs even dimensions.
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
      "-movflags", "+faststart", // The moov atom goes first, so the app can stream it.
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
      return stopping;
    },
  };
}
