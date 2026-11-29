/**
 * The speech-to-text seam (plan 05 A0/A1): the Codefox Admin gateway's transcriber, given ONE channel of audio as a mono 16-bit
 * PCM WAV at the recording's own rate (8 or 16 kHz — nothing is resampled), and returning timed segments in seconds
 * from the start of that file. The pipeline splits the channels and cuts hold from channel 2 itself, so every vendor
 * sees exactly the same audio and no vendor's multichannel mode is relied on.
 *
 * Failures are typed, never thrown as bare errors: `retryable` (429, 5xx, a timeout, a dropped connection) is retried
 * with backoff on the same route; anything else (a 4xx: the audio or the request refused, the key refused) is
 * terminal. There is no fallback — a gateway that stays down fails visibly.
 */
export interface SttSegment {
  /** Seconds from the start of the file sent. */
  start: number; end: number; text: string;
  /** 0–1 where the vendor says (Whisper: exp(avg_logprob); Scribe: mean word probability); null where it doesn't. */
  confidence: number | null;
  /** Whisper's own "probably not speech" (0–1); null where the vendor has no such figure. */
  noSpeechProb: number | null;
}
export interface SttResult { language: string | null; segments: SttSegment[]; model: string }

export interface SttRequest {
  /** One channel as a mono 16-bit PCM WAV — file-backed in the job (`fs.openAsBlob`), so sending it reads nothing onto the engine's thread. */
  audio: Blob;
  /** The audio's length, for cost and a sanity check. */
  durationMs: number;
  /** ISO 639-1, the tenant's (`ai_policies.languages`); every call is English today (founder). */
  language: string;
  /** The tenant's words to expect (`ai_policies.vocabulary`, Settings → AI): names to spell as written. Capped before sending. */
  vocabulary?: string[];
  signal?: AbortSignal;
  /** Called after each request the gateway answered — one for the lane, or one per piece — with its length and the model that heard it. */
  onAnswered?: (ms: number, model: string) => Promise<void>;
  /** The Cape user the call belonged to: the Admin gateway meters the request on their org. Never sent to a vendor. */
  externalUserId?: string;
}

/** The Codefox Admin gateway's own refusals (`lib/ai/gateway.ts`), each terminal and worded as itself. */
export type GatewayRefusalCode = "gateway_app_disabled" | "gateway_limit_reached" | "gateway_has_no_key" | "gateway_refused";

export class SttError extends Error {
  constructor(readonly code: "route_down" | "route_refused" | GatewayRefusalCode, readonly retryable: boolean, readonly status: number | null, detail: string) {
    super(detail);
  }
}

export interface SttAdapter {
  transcribe(request: SttRequest): Promise<SttResult>;
}

/** Shared by the adapters: what an HTTP status means for the job. */
export function sttStatusError(vendor: string, status: number, body: string): SttError {
  const retryable = status === 408 || status === 425 || status === 429 || status >= 500;
  // The vendor's error body may echo request fields, never transcript text; it is still cut short for the job row.
  return new SttError(retryable ? "route_down" : "route_refused", retryable, status, `${vendor} ${status}: ${body.replace(/\s+/g, " ").slice(0, 160)}`);
}

/** A transport failure (DNS, reset, our own timeout): retryable. */
export function sttTransportError(vendor: string, error: unknown): SttError {
  const name = error instanceof Error ? error.name : "";
  // The shared client's own deadline arrives as a `timeout` kind (`@codefox/shared/ai/transcribe.ts`).
  const timedOut = name === "AbortError" || name === "TimeoutError" || (error as { kind?: unknown } | null)?.kind === "timeout";
  const reason = timedOut ? "timed out" : error instanceof Error ? error.message : String(error);
  return new SttError("route_down", true, null, `${vendor}: ${reason}`);
}

/** A mono 16-bit WAV's rate, frame count and where its samples start, from its first 4 KB. */
export async function laneHeader(audio: Blob): Promise<{ sampleRate: number; frames: number; dataOffset: number }> {
  const head = Buffer.from(await audio.slice(0, 4096).arrayBuffer());
  let offset = 12, rate = 0, channels = 1;
  while (offset + 8 <= head.length) {
    const id = head.toString("ascii", offset, offset + 4), size = head.readUInt32LE(offset + 4), body = offset + 8;
    if (id === "fmt ") { channels = head.readUInt16LE(body + 2); rate = head.readUInt32LE(body + 4); }
    else if (id === "data") return { sampleRate: rate, frames: Math.floor(Math.min(size, audio.size - body) / (2 * channels)), dataOffset: body };
    offset = body + size + (size % 2);
  }
  throw new Error("wav_no_data");
}
