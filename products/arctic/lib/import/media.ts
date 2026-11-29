import "server-only";
import { spawn } from "node:child_process";

/** A failure whose message is for the person who imported the file. */
export class MediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MediaError";
  }
}

/** Probing is quick; converting a five-hour recording is not, so only the signal bounds it. */
const PROBE_TIMEOUT_MS = 60_000;
const STDERR_TAIL_BYTES = 2000;

interface Ran {
  code: number | null;
  stdout: string;
  stderrTail: string;
}

/** argv array, never a shell; killed on the signal or the timeout. A missing binary is a thrown ENOENT. */
function run(bin: string, args: string[], opts: { signal?: AbortSignal; timeoutMs?: number; stdoutMax?: number }): Promise<Ran> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(abortError(opts.signal));
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderrTail = "";
    const max = opts.stdoutMax ?? 1024 * 1024;
    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < max) stdout += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderrTail = (stderrTail + d.toString("utf8")).slice(-STDERR_TAIL_BYTES);
    });
    let timedOut = false;
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, opts.timeoutMs)
      : null;
    const onAbort = () => child.kill("SIGKILL");
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    const done = () => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
    };
    child.on("error", (err) => {
      done();
      reject(err);
    });
    child.on("close", (code) => {
      done();
      if (opts.signal?.aborted) return reject(abortError(opts.signal));
      if (timedOut) return reject(new MediaError("Reading this file took too long."));
      resolve({ code, stdout, stderrTail });
    });
  });
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
}

/** The tool is missing or would not start: not the person's file, so say so plainly. */
function toolError(bin: string, err: unknown): Error {
  if (err instanceof MediaError || (err instanceof Error && err.name === "AbortError")) return err as Error;
  console.error(`[import] ${bin} could not run:`, err instanceof Error ? err.message : err);
  return err instanceof Error && (err as NodeJS.ErrnoException).code === "ENOENT"
    ? new MediaError("This server cannot read audio or video files right now.")
    : (err as Error);
}

/** Duration in seconds (0 when the container does not say) and whether any audio stream exists. */
export async function probeMedia(path: string, opts: { signal?: AbortSignal } = {}): Promise<{ durationSec: number; hasAudio: boolean }> {
  let ran: Ran;
  try {
    ran = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", path], {
      signal: opts.signal,
      timeoutMs: PROBE_TIMEOUT_MS,
    });
  } catch (err) {
    throw toolError("ffprobe", err);
  }
  if (ran.code !== 0) {
    console.error(`[import] ffprobe exited ${ran.code}: ${ran.stderrTail.trim()}`);
    throw new MediaError("This file could not be read as audio or video.");
  }
  let parsed: { format?: { duration?: unknown }; streams?: { codec_type?: unknown }[] };
  try {
    parsed = JSON.parse(ran.stdout);
  } catch {
    throw new MediaError("This file could not be read as audio or video.");
  }
  const d = Number(parsed.format?.duration);
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  return {
    durationSec: Number.isFinite(d) && d > 0 ? d : 0,
    hasAudio: streams.some((s) => s?.codec_type === "audio"),
  };
}

/**
 * First audio stream to 16 kHz mono s16 FLAC: the shape of the bot's own
 * whole-call capture. The stt server decodes with libsndfile, which cannot
 * read mp4, m4a or webm, so everything is converted before it is sent.
 */
export async function convertForTranscription(input: string, output: string, opts: { signal?: AbortSignal } = {}): Promise<void> {
  let ran: Ran;
  try {
    ran = await run(
      "ffmpeg",
      // prettier-ignore
      ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i", input, "-map", "0:a:0", "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000", "-sample_fmt", "s16", "-c:a", "flac", output],
      { signal: opts.signal },
    );
  } catch (err) {
    throw toolError("ffmpeg", err);
  }
  if (ran.code !== 0) {
    console.error(`[import] ffmpeg exited ${ran.code}: ${ran.stderrTail.trim()}`);
    throw new MediaError(
      /matches no streams|does not contain any stream/i.test(ran.stderrTail)
        ? "This file has no audio to transcribe."
        : "This file could not be read as audio or video.",
    );
  }
}
