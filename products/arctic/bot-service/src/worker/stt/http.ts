import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { config } from "../../config.js";
import type { SttResult, SttSegment, SttWord } from "./index.js";

/**
 * STT via the stack's OpenAI-compatible `/v1/audio/transcriptions` server (the
 * bundled Parakeet server in products/arctic/stt, the `stt` service in
 * docker-compose.yml). Each finished WAV chunk is POSTed as multipart form-data
 * and the transcript comes back as JSON.
 *
 * Transcription runs on the box rather than a paid API, and in its own
 * container rather than the meeting worker's, so a meeting here is "just a
 * browser".
 *
 * Timing is requested at the finest level the server offers and degraded once,
 * stickily, on refusal: word timestamps → segment timestamps → plain text.
 * Word timing is what lets the transcription loop attribute a turn change to
 * the word it happened at; segments keep phrase resolution; plain text keeps
 * whole-chunk attribution. Every rung is a correct transcript.
 *
 * A failed request (network, timeout, non-2xx) resolves to
 * `{ text: "", failed: true }` rather than throwing, so a single bad chunk
 * never tears down the transcription loop: the meeting keeps recording.
 * `failed` is what tells an outage apart from silence, and `retryable` says
 * whether the caller may send the chunk again (../transcribe.ts does, in order;
 * the participant-audio lane does not).
 */

/** Sticky downgrades: set after a server rejects the request shape once, so we
 * stop paying a failed round-trip per chunk. Word timing first (the newer,
 * less universal parameter), then verbose_json itself. A 408 or 429 says the
 * server was busy, not that it refused the shape, so neither downgrades. */
let wordTimestampsUnsupported = false;
let verboseJsonUnsupported = false;

/** Turned away before decoding: the server is busy (503, 429) or a proxy in
 * front of it got no answer (502, 504). A 500 is the decoder failing on this
 * audio, which sending it again repeats. */
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
/** Nothing was listening (the stt container restarting) or the connection was
 * cut; undici reports a peer that closed the socket as UND_ERR_SOCKET. A
 * client timeout is not here: the server may still be decoding that chunk. */
const RETRYABLE_ERRORS = new Set(["ECONNREFUSED", "ECONNRESET", "UND_ERR_SOCKET"]);

/** Retry-After as ms: delay-seconds or an HTTP date. */
function retryAfterMsOf(header: string | null): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

/** A thrown fetch or read error as a short code: "timeout", or the system
 * code fetch hides in `cause` ("ECONNREFUSED"), or the error's name. */
function errorCodeOf(err: unknown): string {
  if (!(err instanceof Error)) return "error";
  if (err.name === "TimeoutError") return "timeout";
  const code = (err as { code?: unknown }).code ?? (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : err.name;
}

/** OpenAI `verbose_json` transcription body — `segments` and (with
 * `timestamp_granularities[]=word`) `words`, timed in seconds. Servers add
 * extra fields (id, tokens, avg_logprob, probability, speaker, …); only what
 * is read below is required, everything else is tolerated. */
interface OpenAiTranscription {
  text?: string;
  segments?: Record<string, unknown>[];
  words?: Record<string, unknown>[];
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Diarizing servers label with a string ("SPEAKER_00") or a number; both
 * become a request-local string label. */
function labelOf(v: unknown): string | undefined {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (finite(v)) return String(v);
  return undefined;
}

/** Map an OpenAI-compatible response body (plain or verbose) onto the STT
 * seam's result. Malformed segments and words are dropped individually — a
 * server quirk must cost timing resolution, never the chunk's transcript. */
export function sttResultFromOpenAiJson(body: OpenAiTranscription): SttResult {
  const text = (body.text ?? "").replace(/\s+/g, " ").trim();
  const segments: SttSegment[] = (body.segments ?? [])
    .filter((s) => finite(s.start) && finite(s.end) && typeof s.text === "string")
    .map((s) => {
      const speaker = labelOf(s.speaker);
      return {
        start: s.start as number,
        end: s.end as number,
        text: (s.text as string).replace(/\s+/g, " ").trim(),
        ...(speaker ? { speaker } : {}),
      };
    })
    .filter((s) => s.text);
  const words: SttWord[] = (body.words ?? [])
    .filter((w) => finite(w.start) && finite(w.end) && typeof (w.word ?? w.text) === "string")
    .map((w) => {
      const confidence = finite(w.probability) ? w.probability : finite(w.confidence) ? w.confidence : undefined;
      const speaker = labelOf(w.speaker);
      return {
        start: w.start as number,
        end: w.end as number,
        text: ((w.word ?? w.text) as string).replace(/\s+/g, " ").trim(),
        ...(confidence !== undefined ? { confidence } : {}),
        ...(speaker ? { speaker } : {}),
      };
    })
    .filter((w) => w.text);
  return {
    text,
    ...(segments.length ? { segments } : {}),
    ...(words.length ? { words } : {}),
  };
}

export async function transcribeWithHttp(wavPath: string): Promise<SttResult> {
  const { url, language, apiKey } = config.stt.http;
  // Once a response has arrived the server has decoded the chunk, so an error
  // reading its body is not worth sending the chunk again for.
  let answered = false;

  try {
    const audio = await readFile(wavPath);
    const form = new FormData();
    // Buffer is a Uint8Array (valid BlobPart); name the part so servers that key
    // off the file extension still see a .wav.
    form.append("file", new Blob([audio], { type: "audio/wav" }), basename(wavPath));
    if (language) form.append("language", language);
    // verbose_json adds per-segment timing (OpenAI spec); word granularity
    // adds a top-level `words` array (the bundled Parakeet server sends both).
    // A server that rejects either downgrades this lane one rung — once, sticky.
    const wantWords = !verboseJsonUnsupported && !wordTimestampsUnsupported;
    form.append("response_format", verboseJsonUnsupported ? "json" : "verbose_json");
    if (wantWords) {
      form.append("timestamp_granularities[]", "word");
      form.append("timestamp_granularities[]", "segment");
    }

    const resp = await fetch(url, {
      method: "POST",
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      body: form,
      // A slow chunk must not wedge the loop forever. A timeout is never
      // retried (the server may still be decoding it): it comes back
      // `failed`, so a mixed chunk's words are lost and a lane utterance
      // falls back to the mixed words.
      signal: AbortSignal.timeout(120_000),
    });
    answered = true;
    if (!resp.ok) {
      if (resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429) {
        if (wantWords) {
          wordTimestampsUnsupported = true;
          console.warn(
            `[stt] http ${resp.status} on timestamp_granularities[]=word: falling back to ` +
              `segment timing (turns split at phrase boundaries, not words).`
          );
          return transcribeWithHttp(wavPath);
        }
        if (!verboseJsonUnsupported) {
          verboseJsonUnsupported = true;
          console.warn(
            `[stt] http ${resp.status} on response_format=verbose_json: falling back to ` +
              `plain json (no per-segment timing; chunks keep whole-chunk speakers).`
          );
          return transcribeWithHttp(wavPath);
        }
      }
      console.error(`[stt] http ${resp.status}: ${(await resp.text().catch(() => "")).slice(0, 300)}`);
      const retryable = RETRYABLE_STATUSES.has(resp.status);
      const retryAfterMs = retryable ? retryAfterMsOf(resp.headers.get("retry-after")) : undefined;
      return {
        text: "",
        failed: true,
        retryable,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        failure: String(resp.status),
      };
    }
    // OpenAI-compatible servers return JSON; some return plain text.
    const ct = resp.headers.get("content-type") ?? "";
    if (ct.includes("application/json")) {
      return sttResultFromOpenAiJson((await resp.json()) as OpenAiTranscription);
    }
    return { text: (await resp.text()).replace(/\s+/g, " ").trim() };
  } catch (err) {
    console.error("[stt] http error:", err instanceof Error ? err.message : err);
    const failure = errorCodeOf(err);
    return { text: "", failed: true, retryable: !answered && RETRYABLE_ERRORS.has(failure), failure };
  }
}

/** One whole-file pass's answer. `busy` is "worth sending again": the stt
 * server turned the request away before decoding (or never answered at all),
 * and the caller answers its own caller with a 503 it may retry. Anything
 * else is final for this attempt: the decoder failed on this audio, or an
 * answer was lost mid-read. */
export type WholeFileTranscribe =
  | { ok: true; text: string; durationSec: number; segments: SttSegment[] }
  | { ok: false; busy: boolean; retryAfterMs?: number; failure: string };

/**
 * The post-meeting whole-file pass (ARC-165): the finished full-call capture
 * (one FLAC of the whole meeting, minutes of audio) sent in ONE request,
 * through the same server and the same admission rules as the live chunks.
 * The server reads the audio's own length and seats anything over 30 s in its
 * deferred tier, so this request waits behind live work by design; a busy
 * server answers 503 with Retry-After, which the caller (the /transcribe
 * route in src/server.ts) passes on to the app untouched.
 *
 * Segments, not words: the app re-attributes speakers itself, and an hour of
 * word timings is a response nobody reads. The sticky verbose_json downgrade
 * above is shared with the chunk lane on purpose: a server that refused
 * verbose_json for chunks refuses it for the pass too.
 */
export async function transcribeWholeFileHttp(path: string, timeoutMs: number): Promise<WholeFileTranscribe> {
  const { url, language, apiKey } = config.stt.http;
  let answered = false;
  try {
    const audio = await readFile(path);
    const form = new FormData();
    // As in transcribeWithHttp: the part keeps the file's name, so servers
    // that key off the extension see the container (`.flac` here).
    form.append("file", new Blob([audio], { type: path.endsWith(".flac") ? "audio/flac" : "audio/wav" }), basename(path));
    if (language) form.append("language", language);
    form.append("response_format", verboseJsonUnsupported ? "json" : "verbose_json");

    const resp = await fetch(url, {
      method: "POST",
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      body: form,
      // The caller's budget, not this lane's 120 s chunk timeout: a deferred
      // request can wait in the server's queue for minutes before its decode
      // even starts.
      signal: AbortSignal.timeout(timeoutMs),
    });
    answered = true;
    if (!resp.ok) {
      // A 4xx refusal (busy is never a refusal: 408 and 429 are statuses) may
      // be this server not knowing verbose_json; one downgrade, shared with
      // the chunk lane, then the answer stands.
      if (resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429 && !verboseJsonUnsupported) {
        verboseJsonUnsupported = true;
        console.warn(
          `[stt] http ${resp.status} on response_format=verbose_json for the whole-file pass, ` +
            `falling back to plain json (no per-segment timing for the re-transcribe pass).`
        );
        return transcribeWholeFileHttp(path, timeoutMs);
      }
      const busy = RETRYABLE_STATUSES.has(resp.status);
      const retryAfterMs = busy ? retryAfterMsOf(resp.headers.get("retry-after")) : undefined;
      return {
        ok: false,
        busy,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        failure: String(resp.status),
      };
    }
    // OpenAI-compatible servers return JSON; some return plain text. A body
    // without segments (a plain-json answer, or text) is still the meeting's
    // transcript: the caller reads an empty segment list and judges it.
    const ct = resp.headers.get("content-type") ?? "";
    if (ct.includes("application/json")) {
      const body = (await resp.json()) as OpenAiTranscription & { duration?: unknown };
      const result = sttResultFromOpenAiJson(body);
      return {
        ok: true,
        text: result.text,
        durationSec: finite(body.duration) ? body.duration : 0,
        segments: result.segments ?? [],
      };
    }
    return { ok: true, text: (await resp.text()).replace(/\s+/g, " ").trim(), durationSec: 0, segments: [] };
  } catch (err) {
    console.error("[stt] whole-file http error:", err instanceof Error ? err.message : err);
    const failure = errorCodeOf(err);
    // No answer came back at all (refused connection, reset, or this client's
    // own timeout with the server possibly still decoding): busy, so the app
    // spends its own retry budget on it. A cut mid-answer is not: the decode
    // happened and nobody read it.
    return { ok: false, busy: !answered, failure };
  }
}
