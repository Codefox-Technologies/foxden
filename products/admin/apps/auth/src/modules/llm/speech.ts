import type { ProviderConfig } from "./service";

/**
 * Always 16-bit WAV at 16 kHz: a caller joins pieces of one prompt by their PCM. **Never retries**: one
 * gateway call is one vendor call.
 * **Privacy:** every failure is a fixed, code-shaped message. The vendor's error body is never read into an
 * Error, the text and the audio are never logged, and only the character count reaches `llm_usage`.
 */

/**
 * Speech can wait, so `/speak` never spends the last 20% of the app's daily calls, which stay for live
 * transcripts and summaries.
 */
const SPEECH_DAILY_SHARE = 0.8;

export function speechBudgetReserved(limits: { dailyCallLimit: number }, usage: { dailyCalls: number }): boolean {
  return usage.dailyCalls >= Math.floor(limits.dailyCallLimit * SPEECH_DAILY_SHARE);
}

const SPEAK_TIMEOUT_MS = 60_000;

const MAX_SPEECH_BYTES = 10_000_000;

const SPEECH_SAMPLE_RATE = 16_000;

type SpeakErrorCode =
  | "upstream_rate_limited"
  | "upstream_timeout"
  | "upstream_unreachable"
  | "upstream_malformed"
  | `upstream_${number}`;

export class SpeakUpstreamError extends Error {
  readonly code: SpeakErrorCode;
  readonly retryAfter?: string;
  constructor(
    code: SpeakErrorCode,
    /** A 429's `retry-after`, only when it is a plain seconds count. */
    retryAfter?: string,
  ) {
    super(code);
    this.code = code;
    this.retryAfter = retryAfter;
    this.name = "SpeakUpstreamError";
  }
}

const RETRY_AFTER_SECONDS = /^\d{1,5}$/;

function isTimeout(error: unknown): boolean {
  const name = error instanceof Error || error instanceof DOMException ? error.name : "";
  return name === "TimeoutError" || name === "AbortError";
}

export async function speakViaOpenAiCompatible(
  config: ProviderConfig,
  model: string,
  input: { text: string; voice: string },
  { timeoutMs = SPEAK_TIMEOUT_MS, fetchImpl = fetch }: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<Uint8Array> {
  let resp: Response;
  try {
    resp = await fetchImpl(`${config.baseUrl.replace(/\/+$/, "")}/audio/speech`, {
      method: "POST",
      headers: { authorization: `Bearer ${config.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model, input: input.text, voice: input.voice, response_format: "wav", sample_rate: SPEECH_SAMPLE_RATE }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new SpeakUpstreamError(isTimeout(error) ? "upstream_timeout" : "upstream_unreachable");
  }

  if (!resp.ok) {
    await resp.body?.cancel().catch(() => {});
    if (resp.status === 429) {
      const retryAfter = resp.headers.get("retry-after")?.trim();
      throw new SpeakUpstreamError("upstream_rate_limited", retryAfter && RETRY_AFTER_SECONDS.test(retryAfter) ? retryAfter : undefined);
    }
    throw new SpeakUpstreamError(`upstream_${resp.status}`);
  }

  let audio: Uint8Array;
  try {
    audio = new Uint8Array(await resp.arrayBuffer());
  } catch (error) {
    throw new SpeakUpstreamError(isTimeout(error) ? "upstream_timeout" : "upstream_malformed");
  }
  // A 200 that is JSON or empty is not audio to hand on.
  const riff = audio.byteLength >= 44 && String.fromCharCode(...audio.subarray(0, 4)) === "RIFF"
    && String.fromCharCode(...audio.subarray(8, 12)) === "WAVE";
  if (!riff || audio.byteLength > MAX_SPEECH_BYTES) throw new SpeakUpstreamError("upstream_malformed");
  return audio;
}
