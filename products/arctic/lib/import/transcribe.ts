import "server-only";
import { retryDelayMs } from "@codefox/shared/jobs/retry.ts";
import { primaryBotServiceUrl } from "../bot/fleet";
import { botServiceSecret } from "../deployment";
import { postFileAndWait, type LongPostAnswer } from "../long-post";
import { parseSttResult, STT_RETRY } from "../retranscribe-queue";

/** A failure of transcribing an import. The message is for the person; `retryable` says whether trying again can help. */
export class ImportTranscribeError extends Error {
  readonly retryable: boolean;
  constructor(message: string, retryable = false) {
    super(message);
    this.name = "ImportTranscribeError";
    this.retryable = retryable;
  }
}

export interface ImportTranscript {
  durationSec: number;
  segments: { start: number; end: number; text: string }[];
}

/** The bot-side route allows 120 minutes; this waits a little longer so its own answer wins. */
const ATTEMPT_TIMEOUT_MS = 125 * 60_000;
/** Every attempt and wait of one transcription. */
const OVERALL_DEADLINE_MS = 4 * 60 * 60_000;

function aborted(signal?: AbortSignal): Error | null {
  if (!signal?.aborted) return null;
  return signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError");
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = aborted(signal);
    if (stop) return reject(stop);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = () => {
      clearTimeout(timer);
      reject(aborted(signal));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Send 16 kHz mono FLAC to the bot-service's `POST /transcribe` (the suite's
 * one speech-to-text client; the app never posts to the stt server) and wait
 * for the segments. The retry shape is the re-transcribe pass's: a 503 means
 * the server is busy and carries Retry-After.
 */
export async function transcribeImportAudio(flacPath: string, opts: { signal?: AbortSignal } = {}): Promise<ImportTranscript> {
  const origin = primaryBotServiceUrl();
  if (!origin) throw new ImportTranscribeError("This server has no transcription service set up.");
  const secret = botServiceSecret();
  const url = `${origin}/transcribe`;
  const deadline = Date.now() + OVERALL_DEADLINE_MS;
  let lastError = "The transcription service stayed busy. Try again shortly.";

  for (let attempt = 1; attempt <= STT_RETRY.maxAttempts; attempt++) {
    const stop = aborted(opts.signal);
    if (stop) throw stop;
    const left = deadline - Date.now();
    if (left <= 0) throw new ImportTranscribeError("The transcription took too long. Try again.", true);

    let resp: LongPostAnswer | null = null;
    try {
      resp = await postFileAndWait(url, secret ? { "X-Bot-Secret": secret } : {}, flacPath, "audio/flac", Math.min(ATTEMPT_TIMEOUT_MS, left));
    } catch (err) {
      const again = aborted(opts.signal);
      if (again) throw again;
      console.error("[import] transcription request failed:", err instanceof Error ? err.message : err);
      lastError = "The transcription service could not be reached. Try again shortly.";
    }

    let retryAfterMs = 0;
    if (resp) {
      if (resp.status >= 200 && resp.status < 300) {
        const parsed = parseSttResult(resp.body as { duration?: unknown; segments?: unknown } | null);
        if (parsed.segments.length === 0) throw new ImportTranscribeError("No speech was found in this recording.");
        return parsed;
      }
      if (resp.status === 413) throw new ImportTranscribeError("This recording is too long to transcribe.");
      if (resp.status === 404 || resp.status === 405) {
        throw new ImportTranscribeError("This server's transcription service needs an update before it can import recordings.");
      }
      if (resp.status === 401 || resp.status === 403) {
        throw new ImportTranscribeError("This server's transcription service did not accept the request.");
      }
      if (resp.status === 503) {
        lastError = "The transcription service is busy. Try again shortly.";
        const ra = Number(resp.retryAfter) * 1000;
        retryAfterMs = Number.isFinite(ra) ? ra : 0;
      } else {
        // 502 and anything else unexpected: the service or the stt server behind it failed.
        console.error(`[import] transcription answered ${resp.status}`);
        lastError = "The transcription service failed. Try again shortly.";
      }
    }
    if (attempt === STT_RETRY.maxAttempts) break;
    await sleep(Math.min(retryDelayMs(STT_RETRY, attempt, { retryAfterMs }), Math.max(0, deadline - Date.now())), opts.signal);
  }
  throw new ImportTranscribeError(lastError, true);
}
