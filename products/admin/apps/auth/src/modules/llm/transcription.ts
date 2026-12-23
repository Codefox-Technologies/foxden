import type { AdminTranscribeSegment } from "@codefox/shared/ai/core.ts";
import { postTranscription, readTranscription, TranscriptionError, type TranscriptionAnswer } from "@codefox/shared/ai/transcribe.ts";
import type { ProviderConfig } from "./service";

/**
 * **Never retries**: one gateway call is one vendor call, and the caller owns backoff.
 * **Privacy:** every failure is a fixed, code-shaped message. The vendor's error body is never read into an
 * Error, the audio and the segments are never logged, and only the length heard reaches `llm_usage`.
 */

/**
 * Under the caller's own 290 s, itself under Node fetch's 300 s headers timeout, so the caller hears this
 * gateway's 504 and not its own abort.
 */
const TRANSCRIBE_TIMEOUT_MS = 240_000;

type TranscribeErrorCode =
  | "upstream_rate_limited"
  | "upstream_timeout"
  | "upstream_unreachable"
  | "upstream_malformed"
  | `upstream_${number}`;

export class TranscribeUpstreamError extends Error {
  readonly code: TranscribeErrorCode;
  readonly retryAfter?: string;
  constructor(
    code: TranscribeErrorCode,
    /** A 429's `retry-after`, only when it is a plain seconds count. */
    retryAfter?: string,
  ) {
    super(code);
    this.code = code;
    this.retryAfter = retryAfter;
    this.name = "TranscribeUpstreamError";
  }
}

interface TranscribeInput {
  audio: Uint8Array;
  language?: string;
  temperature?: number;
  /** Whisper's vocabulary hint, already capped (`capVocabulary`) and joined. */
  prompt?: string;
  /** The vendor reads the format from the file's name, so an MP3 named `.wav` is a gamble. Absent, it is a WAV. */
  file?: { name: string; type: string };
}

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
 * Only a name hint: the bytes are the signed ones, whatever the header says. A WAV when the type is not one
 * the vendor takes.
 */
export function audioFileFor(contentType: string | null): { name: string; type: string } {
  const type = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const ext = Object.hasOwn(AUDIO_EXTENSIONS, type) ? AUDIO_EXTENSIONS[type] : undefined;
  return ext ? { name: `audio.${ext}`, type } : { name: "audio.wav", type: "audio/wav" };
}

interface TranscribeUpstreamResult {
  language: string | null;
  /** Null when the vendor did not say. */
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

  // Whisper's own field names, so a caller reads them as it reads a direct Groq answer.
  const segments: AdminTranscribeSegment[] = read.segments.map((s) => ({
    start: s.start,
    end: s.end,
    text: s.text,
    ...(s.avg_logprob !== undefined ? { avg_logprob: s.avg_logprob } : {}),
    ...(s.no_speech_prob !== undefined ? { no_speech_prob: s.no_speech_prob } : {}),
  }));
  return { language: read.language, duration: read.duration, segments };
}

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
