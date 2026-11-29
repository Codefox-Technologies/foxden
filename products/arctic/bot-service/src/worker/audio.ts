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
 * Per-worker audio capture. Creates a dedicated PulseAudio null-sink that the
 * worker's Chromium outputs to (via PULSE_SINK), then records the sink's monitor
 * — i.e. the mixed audio of everyone else in the call — into rolling WAV chunks
 * for transcription. Isolating a sink per worker lets multiple bots run on one box.
 */
export interface AudioCapture {
  sinkName: string;
  chunkDir: string;
  /** The capture quanta's length in seconds. Quanta are a recording grid
   * only; the transcription loop groups them into pause-cut units with real
   * windows (./chunker.ts), so nothing downstream assumes a segment length. */
  quantumSeconds: number;
  /**
   * Wall-clock ms (Date.now()) when recording started. Quantum `idx` covers
   * [captureStartMs + idx*quantumSeconds*1000, +quantumSeconds*1000), which
   * anchors the chunker's absolute timeline for every unit's real window.
   */
  captureStartMs: number;
  /**
   * Wall-clock ms when ffmpeg stopped without being asked (it exited, or never
   * started), or null while it runs and after a requested stop. From that
   * moment the call records nothing, and a quiet transcript cannot say why.
   */
  readonly stoppedUnexpectedlyAt: number | null;
  /**
   * Close the in-progress chunk and leave it on disk. Memoized + idempotent.
   *
   * Exists because the LAST chunk is otherwise read while ffmpeg is still
   * writing it: the segment muxer patches a wav's RIFF/data sizes only when
   * it closes the file, so a half-written chunk reaches STT with placeholder
   * lengths and comes back "Invalid data found when processing input" — the
   * final seconds of the meeting, silently missing from the transcript. Call
   * this BEFORE the transcription loop's final flush; `stop()` afterwards
   * still releases the sink and chunk dir.
   */
  finalize: () => Promise<void>;
  /**
   * Finalize (above) and then release: unload the sink module and remove the
   * chunk dir. Memoized + idempotent; later calls await the same teardown.
   * Never rejects. Do not call before the final flush — it deletes the chunks.
   */
  stop: () => Promise<void>;
}

export async function startAudioCapture(botId: string): Promise<AudioCapture> {
  const sinkName = `recall_${botId}`.replace(/[^a-zA-Z0-9_]/g, "_");
  // 5 s quanta: a fine recording grid for the silence-driven chunker
  // (./chunker.ts), which groups them into units of roughly 26 to 29 s cut at
  // a pause, hard-capped under the STT server's 30 s STT_VAD_OVER_SEC so one
  // unit stays one pass. The quanta themselves are never transcribed.
  const quantumSeconds = QUANTUM_SECONDS;

  const { stdout } = await pexec("pactl", [
    "load-module",
    "module-null-sink",
    `sink_name=${sinkName}`,
    `sink_properties=device.description=${sinkName}`,
  ]);
  const moduleId = stdout.trim();

  // Past this point the module is loaded but the caller doesn't hold moduleId yet
  // — it only learns it via the returned handle. A throw here would strand the
  // sink for the life of the box, so unwind before letting the error out.
  let chunkDir: string | undefined;
  let ff: ChildProcess;
  // Stamp the start just before ffmpeg begins writing chunk-00000; segment N's
  // wall-clock window is measured from here.
  const captureStartMs = Date.now();
  try {
    chunkDir = await mkdtemp(join(tmpdir(), `recall-${sinkName}-`));

    // Capture the sink monitor → 16 kHz mono → fixed-length WAV quanta. The
    // chunker reads each finished quantum; quantum index × length anchors its
    // timeline until the WAV's own sample count refines it.
    ff = spawn(
      "ffmpeg",
      [
        "-loglevel", "error",
        "-f", "pulse", "-i", `${sinkName}.monitor`,
        // STT conditioning (ARC-164), off-able from Settings; see audioFilters.ts.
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

  // How late the quantum clock starts against captureStartMs (ffmpeg's
  // start-up, the PulseAudio connection, its read buffer). Every unit's
  // window is anchored on captureStartMs, so this offset shifts each mixed
  // line against the wall-clock speaker timelines. Logged once to size it
  // before anything corrects it: quantum 0's last write is its close, one
  // quantum after its first sample, and quantum 1 appearing means it has
  // closed. No line if the chunker deleted quantum 0 first (a join under
  // 2 × QUANTUM_SECONDS).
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

  // spawn() reports a failed exec asynchronously, so an unusable ffmpeg surfaces
  // here rather than as a throw above.
  ff.on("error", (err) => {
    if (!stopRequested) stoppedUnexpectedlyAt ??= Date.now();
    console.error(`[${botId}] audio capture ffmpeg (${sinkName}) failed:`, err instanceof Error ? err.message : err);
  });
  ff.on("exit", (code, signal) => {
    exited = true;
    stopSkew();
    // An exit we asked for is the normal teardown path. An exit we didn't means
    // the rest of the call records silence, and transcribe.ts can't tell that
    // apart from a quiet meeting — so it's only visible if it's logged here.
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
      // ffmpeg may already have died on its own — no exit event is coming.
      if (exited) return finish();
      ff.once("exit", finish);
      try {
        ff.kill("SIGINT"); // graceful: ffmpeg closes the in-progress chunk
      } catch {
        finish();
      }
      // Backstop: a stuck ffmpeg must never hold the sink and chunk dir open.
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
      // Finalize first so the last chunk is closed and readable, THEN release
      // — releaseSink deletes the chunk dir, so the order is load-bearing.
      stopping = finalize().then(releaseSink);
      return stopping;
    },
  };
}
