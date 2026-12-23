import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { config } from "../../config.js";
import type { SttResult, SttSegment, SttWord } from "./index.js";
import { AnswerCutError, postFileForm } from "./postFile.js";

/**
 * The stack's `stt` service (products/arctic/stt). Asks for word times, then segment times, then plain text,
 * stepping down once when refused.
 * A failed request resolves to `{ text: "", failed: true }`, never a throw, so one bad chunk does not stop the
 * loop. `failed` tells an outage from silence; `retryable` says whether to send the chunk again.
 */

/** Set after one refusal, so later chunks skip it. A 408 or 429 means busy, not refused, so neither counts. */
let wordTimestampsUnsupported = false;
let verboseJsonUnsupported = false;

/** Turned away before decoding. Not a 500: the decoder failed on this audio and would again. */
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
/**
 * Nothing was listening, or the connection was cut (undici calls that UND_ERR_SOCKET). Not a client timeout:
 * the server may still be decoding.
 */
const RETRYABLE_ERRORS = new Set(["ECONNREFUSED", "ECONNRESET", "UND_ERR_SOCKET"]);

function retryAfterMsOf(header: string | null): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

/** fetch hides the system code in `cause`. */
function errorCodeOf(err: unknown): string {
  if (!(err instanceof Error)) return "error";
  if (err.name === "TimeoutError") return "timeout";
  const code = (err as { code?: unknown }).code ?? (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : err.name;
}

/** Times are in seconds. Extra fields are tolerated. */
interface OpenAiTranscription {
  text?: string;
  segments?: Record<string, unknown>[];
  words?: Record<string, unknown>[];
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Some servers send a string label, some a number. */
function labelOf(v: unknown): string | undefined {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (finite(v)) return String(v);
  return undefined;
}

/** Malformed segments and words are dropped one by one: that may cost timing, never the transcript. */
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
  // Once a response has arrived the server has decoded the chunk, so a read error is not worth sending it again.
  let answered = false;

  try {
    const audio = await readFile(wavPath);
    const form = new FormData();
    // Named, because some servers go by the file extension.
    form.append("file", new Blob([audio], { type: "audio/wav" }), basename(wavPath));
    if (language) form.append("language", language);
    // A server that rejects either steps this lane down once, for good.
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
      // Never retried: the server may still be decoding.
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
    // Some servers return plain text.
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

/**
 * `busy` means worth sending again: turned away before decoding, or never answered. Anything else is final for
 * this attempt.
 */
export type WholeFileTranscribe =
  | { ok: true; text: string; durationSec: number; segments: SttSegment[] }
  | { ok: false; busy: boolean; retryAfterMs?: number; failure: string };

/**
 * The whole recording in one request. The server seats anything over 30 s behind live work, and a busy one's
 * 503 and Retry-After go back to the app. Segments, not words: the app attributes speakers itself. Shares the
 * chunk lane's verbose_json downgrade on purpose.
 */
export async function transcribeWholeFileHttp(
  path: string,
  timeoutMs: number,
  language?: string,
): Promise<WholeFileTranscribe> {
  const { url, language: defaultLanguage, apiKey } = config.stt.http;
  try {
    const resp = await postFileForm(url, {
      path,
      contentType: path.endsWith(".flac") ? "audio/flac" : "audio/wav",
      fields: {
        language: language ?? defaultLanguage,
        response_format: verboseJsonUnsupported ? "json" : "verbose_json",
      },
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      // Not the chunk timeout: the request can wait in the server's queue for minutes.
      timeoutMs,
    });
    if (resp.status < 200 || resp.status >= 300) {
      // It may not know verbose_json: one downgrade, then the answer stands.
      if (resp.status >= 400 && resp.status < 500 && resp.status !== 408 && resp.status !== 429 && !verboseJsonUnsupported) {
        verboseJsonUnsupported = true;
        console.warn(
          `[stt] http ${resp.status} on response_format=verbose_json for the whole-file pass, ` +
            `falling back to plain json (no per-segment timing for the re-transcribe pass).`
        );
        return transcribeWholeFileHttp(path, timeoutMs, language);
      }
      const busy = RETRYABLE_STATUSES.has(resp.status);
      const retryAfterMs = busy ? retryAfterMsOf(resp.retryAfter) : undefined;
      return {
        ok: false,
        busy,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        failure: String(resp.status),
      };
    }
    // A body without segments is still the transcript: the caller gets an empty list and judges it.
    if (resp.contentType.includes("application/json")) {
      const body = JSON.parse(resp.body) as OpenAiTranscription & { duration?: unknown };
      const result = sttResultFromOpenAiJson(body);
      return {
        ok: true,
        text: result.text,
        durationSec: finite(body.duration) ? body.duration : 0,
        segments: result.segments ?? [],
      };
    }
    return { ok: true, text: resp.body.replace(/\s+/g, " ").trim(), durationSec: 0, segments: [] };
  } catch (err) {
    console.error("[stt] whole-file http error:", err instanceof Error ? err.message : err);
    // No answer at all is busy, so the app retries. An answer cut midway is not: the decoding was done.
    const busy = !(err instanceof AnswerCutError || err instanceof SyntaxError);
    return { ok: false, busy, failure: errorCodeOf(err) };
  }
}
