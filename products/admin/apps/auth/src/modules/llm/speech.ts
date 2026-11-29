import type { ProviderConfig } from "./service";

/**
 * The gateway's one call to an OpenAI-compatible text-to-speech endpoint —
 * Groq's `POST <base>/audio/speech` (the base already ends in `/openai/v1`,
 * `providers.ts`), JSON in, audio out. Groq's reference
 * (console.groq.com/docs/api-reference, "Create speech", read 2026-10-20):
 * `model`, `input`, `voice`, `response_format` (`flac`, `mp3`, `mulaw`, `ogg`,
 * `wav`; default mp3) and `sample_rate` (8000 … 48000; default 48000).
 *
 * Always asks for 16-bit WAV at 16 kHz: a caller joins pieces of one prompt
 * by their PCM, and a phone line carries 8 kHz anyway — 16 kHz keeps a browser
 * preview clear at a third of the default's size.
 *
 * Its own adapter, like `transcription.ts`. **Never retries** — one gateway
 * call is one vendor call, and the caller owns backoff.
 *
 * **Privacy:** every failure is a fixed, code-shaped message. The vendor's
 * error body is never read into an Error, the text and the audio are never
 * logged, and only the character count reaches `llm_usage`.
 */

/**
 * Speech shares the app's daily call ceiling with its live work (Cape's transcripts and summaries), and is the one
 * kind of call that can wait. So `/speak` never spends the last 20% of the day's calls: past this share it refuses
 * `speech_budget_reserved` (429), and `/speak/status` says so. The ceiling itself is unchanged for every other route.
 */
export const SPEECH_DAILY_SHARE = 0.8;

/** Whether this app has used the share of today's calls speech may use. */
export function speechBudgetReserved(limits: { dailyCallLimit: number }, usage: { dailyCalls: number }): boolean {
  return usage.dailyCalls >= Math.floor(limits.dailyCallLimit * SPEECH_DAILY_SHARE);
}

/** A 200-character prompt renders in a few seconds; well under the caller's own budget. */
export const SPEAK_TIMEOUT_MS = 60_000;

/** A WAV larger than this is not one 200-character prompt (≈15 s at 16 kHz is ~0.5 MB). */
export const MAX_SPEECH_BYTES = 10_000_000;

export const SPEECH_SAMPLE_RATE = 16_000;

export type SpeakErrorCode =
  | "upstream_rate_limited"
  | "upstream_timeout"
  | "upstream_unreachable"
  | "upstream_malformed"
  | `upstream_${number}`;

export class SpeakUpstreamError extends Error {
  constructor(
    readonly code: SpeakErrorCode,
    /** A 429's `retry-after`, only when it is a plain seconds count. */
    readonly retryAfter?: string,
  ) {
    super(code);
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
  // A WAV, or nothing: a 200 that is JSON or empty is not audio to hand on.
  const riff = audio.byteLength >= 44 && String.fromCharCode(...audio.subarray(0, 4)) === "RIFF"
    && String.fromCharCode(...audio.subarray(8, 12)) === "WAVE";
  if (!riff || audio.byteLength > MAX_SPEECH_BYTES) throw new SpeakUpstreamError("upstream_malformed");
  return audio;
}
