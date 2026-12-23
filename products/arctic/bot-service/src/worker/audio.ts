import { spawn, execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QUANTUM_SECONDS } from "./chunker.js";

import { config } from "../config.js";
import { audioFilterArgs } from "./audioFilters.js";

const pexec = promisify(execFile);

/**
 * A PulseAudio null-sink per worker, so several bots can run on one box. Chromium plays into it (PULSE_SINK)
 * and its monitor is recorded.
 */
export interface AudioCapture {
  sinkName: string;
  chunkDir: string;
  /** A recording grid only: ./chunker.ts groups quanta into units, so nothing may assume a segment length. */
  quantumSeconds: number;
  /**
   * Date.now() when recording started. Quantum `idx` covers [captureStartMs + idx*quantumSeconds*1000,
   * +quantumSeconds*1000).
   */
  captureStartMs: number;
  /**
   * When ffmpeg stopped by itself; null while it runs and after a requested stop. Nothing is recorded after it,
   * and a quiet transcript cannot say why.
   */
  readonly stoppedUnexpectedlyAt: number | null;
  /**
   * Closes the last chunk and leaves it on disk. Call it before the transcription loop's final flush: a wav's
   * sizes are written only when the file is closed, so a half-written chunk fails in STT and the last seconds
   * are lost. Idempotent.
   */
  finalize: () => Promise<void>;
  /**
   * Finalizes, then releases the sink and deletes the chunks, so never call it before the final flush.
   * Idempotent; never rejects.
   */
  stop: () => Promise<void>;
}

export async function startAudioCapture(botId: string): Promise<AudioCapture> {
  const sinkName = `recall_${botId}`.replace(/[^a-zA-Z0-9_]/g, "_");
  const quantumSeconds = QUANTUM_SECONDS;

  const { stdout } = await pexec("pactl", [
    "load-module",
    "module-null-sink",
    `sink_name=${sinkName}`,
    `sink_properties=device.description=${sinkName}`,
  ]);
  const moduleId = stdout.trim();

  // The caller does not hold moduleId yet, so a throw here must unload the sink or it stays for the life of the
  // box.
  let chunkDir: string | undefined;
  let ff: ChildProcess;
  // Just before ffmpeg writes chunk-00000: every segment's window is measured from here.
  const captureStartMs = Date.now();
  try {
    chunkDir = await mkdtemp(join(tmpdir(), `recall-${sinkName}-`));

    ff = spawn(
      "ffmpeg",
      [
        "-loglevel", "error",
        "-f", "pulse", "-i", `${sinkName}.monitor`,
        ...audioFilterArgs(config.audioCleanup),
        "-ac", "1", "-ar", "16000",
        "-f", "segment", "-segment_time", String(quantumSeconds),
        "-reset_timestamps", "1",
        join(chunkDir, "chunk-%05d.wav"),
      ],
      { stdio: ["ignore", "ignore", "inherit"] }
    );
  } catch (err) {
    if (chunkDir) await rm(chunkDir, { recursive: true, force: true }).catch(() => {});
    await pexec("pactl", ["unload-module", moduleId]).catch(() => {});
    throw err;
  }

  let exited = false;
  let stopRequested = false;
  let stoppedUnexpectedlyAt: number | null = null;

  // How late the quantum clock starts against captureStartMs, which shifts every mixed line against the speaker
  // timelines. Logged once, to measure it; no line when the chunker deleted quantum 0 first.
  let skewDone = false;
  const skewTimer = setInterval(() => {
    stat(join(chunkDir, "chunk-00001.wav"))
      .then(async () => {
        if (skewDone) return;
        stopSkew();
        const first = await stat(join(chunkDir, "chunk-00000.wav"));
        const skewMs = Math.round(first.mtimeMs - quantumSeconds * 1000 - captureStartMs);
        console.log(`[${botId}] [audio] startSkewMs=${skewMs}`);
      })
      .catch(() => {});
  }, 250);
  skewTimer.unref?.();
  function stopSkew() {
    skewDone = true;
    clearInterval(skewTimer);
  }

  // spawn() reports a failed exec asynchronously, not as a throw above.
  ff.on("error", (err) => {
    if (!stopRequested) stoppedUnexpectedlyAt ??= Date.now();
    console.error(`[${botId}] audio capture ffmpeg (${sinkName}) failed:`, err instanceof Error ? err.message : err);
  });
  ff.on("exit", (code, signal) => {
    exited = true;
    stopSkew();
    // After an exit we did not ask for, the call records silence, which transcribe.ts cannot tell from a quiet
    // meeting: this log is the only sign.
    if (stopRequested) return;
    stoppedUnexpectedlyAt ??= Date.now();
    console.error(
      `[${botId}] audio capture ffmpeg (${sinkName}) exited unexpectedly ` +
        `(code=${code}, signal=${signal}): no audio will be captured for the rest of the call`
    );
  });

  const releaseSink = async () => {
    await pexec("pactl", ["unload-module", moduleId]).catch(() => {});
    await rm(chunkDir, { recursive: true, force: true }).catch(() => {});
  };

  let finalizing: Promise<void> | null = null;
  let stopping: Promise<void> | null = null;
  const finalize = (): Promise<void> => {
    if (finalizing) return finalizing;
    stopRequested = true;
    stopSkew();
    finalizing = new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      // ffmpeg may have died already, and then no exit event comes.
      if (exited) return finish();
      ff.once("exit", finish);
      try {
        ff.kill("SIGINT"); // SIGINT lets ffmpeg close the chunk in progress.
      } catch {
        finish();
      }
      // A stuck ffmpeg must never hold the sink and chunk dir open.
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

  return {
    sinkName,
    chunkDir,
    quantumSeconds,
    captureStartMs,
    get stoppedUnexpectedlyAt() {
      return stoppedUnexpectedlyAt;
    },
    finalize,
    stop() {
      if (stopping) return stopping;
      // Finalize first: releaseSink deletes the chunk dir.
      stopping = finalize().then(releaseSink);
      return stopping;
    },
  };
}
