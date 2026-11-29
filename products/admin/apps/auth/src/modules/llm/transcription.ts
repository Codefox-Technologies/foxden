import type { AdminTranscribeSegment } from "@codefox/shared/ai/core.ts";
import { postTranscription, readTranscription, TranscriptionError, type TranscriptionAnswer } from "@codefox/shared/ai/transcribe.ts";
import type { ProviderConfig } from "./service";

/**
 * The gateway's one call to an OpenAI-compatible speech-to-text endpoint —
 * Groq's `POST <base>/audio/transcriptions` (the base already ends in
 * `/openai/v1`, `providers.ts`), multipart: the audio, the model, and
 * `verbose_json` with segment timestamps, because a call transcript is lines on
 * the recording, not one blob of text.
 *
 * Its own adapter, like `systemone.ts`: this is not a chat dialect. **Never
 * retries** — the caller (Cape's AI jobs) owns backoff on its pinned route, and
 * one gateway call is one vendor call.
 *
 * **Privacy:** every failure is a fixed, code-shaped message. The vendor's
 * error body is never read into an Error, the audio and the segments are never
 * logged, and only the length of what was heard reaches `llm_usage`.
 */

/**
 * Groq's upstream budget for one piece (Cape sends at most ~24 MB, 20 minutes
 * of audio). Under the caller's own 290 s, which is under Node fetch's 300 s
 * headers timeout, so the caller hears this gateway's 504 rather than its own
 * abort.
 */
export const TRANSCRIBE_TIMEOUT_MS = 240_000;

export type TranscribeErrorCode =
  | "upstream_rate_limited"
  | "upstream_timeout"
  | "upstream_unreachable"
  | "upstream_malformed"
  | `upstream_${number}`;

export class TranscribeUpstreamError extends Error {
  constructor(
    readonly code: TranscribeErrorCode,
    /** A 429's `retry-after`, only when it is a plain seconds count. */
    readonly retryAfter?: string,
  ) {
    super(code);
    this.name = "TranscribeUpstreamError";
  }
}

export interface TranscribeInput {
  audio: Uint8Array;
  language?: string;
  temperature?: number;
  /**
   * Whisper's `prompt`: the caller's vocabulary hint, already capped
   * (`capVocabulary` in `@codefox/shared/ai/core.ts`) and joined. Words to
   * spell as written; absent, no prompt is sent.
   */
  prompt?: string;
  /**
   * What the audio is, from the caller's `content-type` (`audioFileFor`). The
   * vendor reads the format from the file's name, so an MP3 named `.wav` is a
   * gamble; absent, it is a WAV, as Cape's pieces always are.
   */
  file?: { name: string; type: string };
}

/** Audio types the vendor takes, by the extension its file name must carry. */
const AUDIO_EXTENSIONS: Record<string, string> = {
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/m4a": "m4a",
  "audio/ogg": "ogg",
  "audio/webm": "webm",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
};

/**
 * The file name and type to hand the vendor for a request's `content-type`:
 * the audio's own kind when it is one the vendor takes, a WAV otherwise (what
 * every caller sent before Fennec's call recordings came through here). Only a
 * name hint: the bytes are the signed ones, whatever the header says.
 */
export function audioFileFor(contentType: string | null): { name: string; type: string } {
  const type = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const ext = Object.hasOwn(AUDIO_EXTENSIONS, type) ? AUDIO_EXTENSIONS[type] : undefined;
  return ext ? { name: `audio.${ext}`, type } : { name: "audio.wav", type: "audio/wav" };
}

export interface TranscribeUpstreamResult {
  language: string | null;
  /** Seconds the vendor heard; null when it did not say. */
  duration: number | null;
  segments: AdminTranscribeSegment[];
}

const RETRY_AFTER_SECONDS = /^\d{1,5}$/;

export async function transcribeViaOpenAiCompatible(
  config: ProviderConfig,
  model: string,
  input: TranscribeInput,
  { timeoutMs = TRANSCRIBE_TIMEOUT_MS, fetchImpl = fetch }: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<TranscribeUpstreamResult> {
  const file = input.file ?? { name: "audio.wav", type: "audio/wav" };
  let answer: TranscriptionAnswer;
  try {
    // The suite's one transcription client (`@codefox/shared/ai/transcribe.ts`): the form, the POST and the deadline.
    // No retry policy and no error body, on purpose (above).
    answer = await postTranscription(
      {
        url: `${config.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`,
        apiKey: config.apiKey,
        model,
        file: new Blob([new Uint8Array(input.audio)], { type: file.type }),
        fileName: file.name,
        responseFormat: "verbose_json",
        timestampGranularities: ["segment"],
        ...(input.language ? { language: input.language } : {}),
        ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
        ...(input.prompt ? { prompt: input.prompt } : {}),
      },
      { timeoutMs, fetchImpl },
    );
  } catch (error) {
    throw upstreamError(error);
  }

  const read = readTranscription(answer);
  if (!read?.segments) throw new TranscribeUpstreamError("upstream_malformed");

  // Whisper's own field names, cut to what a transcript needs: the caller
  // reads these exactly as it reads a direct Groq answer.
  const segments: AdminTranscribeSegment[] = read.segments.map((s) => ({
    start: s.start,
    end: s.end,
    text: s.text,
    ...(s.avg_logprob !== undefined ? { avg_logprob: s.avg_logprob } : {}),
    ...(s.no_speech_prob !== undefined ? { no_speech_prob: s.no_speech_prob } : {}),
  }));
  return { language: read.language, duration: read.duration, segments };
}

/** The shared client's failure as this route's code-shaped one; the vendor's body was never read. */
function upstreamError(error: unknown): TranscribeUpstreamError {
  if (!(error instanceof TranscriptionError)) return new TranscribeUpstreamError("upstream_unreachable");
  if (error.kind === "timeout" && !error.status) return new TranscribeUpstreamError("upstream_timeout");
  if (!error.answered) return new TranscribeUpstreamError("upstream_unreachable");
  if (error.status === 429) {
    const retryAfter = error.retryAfter;
    return new TranscribeUpstreamError("upstream_rate_limited", retryAfter && RETRY_AFTER_SECONDS.test(retryAfter) ? retryAfter : undefined);
  }
  if (error.status && error.status >= 200 && error.status < 300) return new TranscribeUpstreamError("upstream_malformed");
  return new TranscribeUpstreamError(`upstream_${error.status ?? 502}` as TranscribeErrorCode);
}
