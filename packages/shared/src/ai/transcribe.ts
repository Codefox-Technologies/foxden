import { AiError, aiErrorKindForStatus, aiRetryDelayMs, type AiRetryPolicy } from "./core.ts";

/**
 * The suite's one client for an OpenAI-compatible speech-to-text endpoint, `POST …/audio/transcriptions`: Groq Cloud,
 * OpenAI, a self-hosted whisper-server, and Admin's gateway upstream. It was written four times (Admin's gateway,
 * Fennec's call recordings, Cape's call pieces, Arctic's meeting chunks), each building the same multipart form and
 * reading the same answer with its own small differences. This file is that form, the POST, the deadline and the
 * answer's parsing; what a failure *means* for a job (retry, skip, a refusal worded for a person) stays in each product,
 * because an outbox job, a piece pipeline and a gateway route each answer it differently.
 *
 * - **A failure is an {@link AiError}** ({@link TranscriptionError}), in the same kinds every chat backend uses, with
 *   the status, a `retry-after` that is a plain number of seconds or an HTTP date, and whether the server answered at
 *   all. Its `message` is code-shaped (`groq_429`, `groq_timeout`): the vendor's error body is never read into it.
 *   A caller that logs a short excerpt of that body (it echoes request fields, never audio) asks for one with
 *   `errorBodyChars` and finds it on `detail`.
 * - **No retry unless asked**, like `postJson` in `backend.ts`. Every caller today owns its own backoff above this
 *   call (Fennec's outbox, Cape's job, Admin's caller), and a second layer would resend 24 MB of audio under the
 *   first one's feet. `retry: AI_RETRY_POLICY` resends the same form for a busy provider, inside the one deadline.
 * - **A caller's own abort rethrows as it came**; only this call's deadline becomes a `timeout`.
 * - Plain `fetch`, no Next and no Node-only import, so a worker or a plain-Node service can use it.
 */

export type TranscriptionResponseFormat = "json" | "verbose_json" | "text";

export interface TranscriptionRequest {
  /** The whole endpoint, `/audio/transcriptions` included. */
  url: string;
  /** Sent as `Authorization: Bearer`; absent, no header (a self-hosted server on the box's own network). */
  apiKey?: string;
  /** Absent, no `model` field (a single-model server). */
  model?: string;
  /** The audio. Its name matters: the vendor reads the format from the extension. */
  file: Blob;
  fileName: string;
  /** Default `verbose_json`. */
  responseFormat?: TranscriptionResponseFormat;
  /** Each sent as `timestamp_granularities[]`, in order. */
  timestampGranularities?: readonly ("word" | "segment")[];
  /** ISO 639-1. */
  language?: string;
  temperature?: number;
  /** Whisper's `prompt`: words to spell as written. Empty is not sent. */
  prompt?: string;
}

export interface TranscriptionOptions {
  /** This call's deadline, every retry inside it. */
  timeoutMs: number;
  /** The caller's own cancel: rethrown as it came, never reported as a timeout. */
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /**
   * Who is called, for the error's `provider` and the prefix of its code (`groq_429`). Default `stt`.
   * Code-shaped: anything but letters, digits, `.`, `_` and `-` is dropped.
   */
  provider?: string;
  /** Off unless given. */
  retry?: AiRetryPolicy;
  /** An undici dispatcher (Fennec's long-timeout agent). Passed through to `fetch` untouched. */
  dispatcher?: unknown;
  /** Read at most this many characters of a non-2xx body into `detail`, whitespace folded. Default 0: never read. */
  errorBodyChars?: number;
}

/** What came back from a 2xx: the body as text, and its content type, for {@link readTranscription}. */
export interface TranscriptionAnswer {
  contentType: string;
  body: string;
}

/** A transcription's failure: an {@link AiError} with what a job needs to decide what to do next. */
export class TranscriptionError extends AiError {
  /** A `retry-after` the server sent with a non-2xx, verbatim when it is a seconds count or an HTTP date. */
  readonly retryAfter?: string;
  /** False when the request never got a status back (refused, reset, timed out): the audio may not have been heard. */
  readonly answered: boolean;
  /** For a transport failure, the system code under fetch's `TypeError` (`ECONNREFUSED`), or the error's name. */
  readonly transportCode?: string;
  /** A non-2xx body's first `errorBodyChars` characters, only when asked for. */
  readonly detail?: string;

  constructor(
    provider: string,
    kind: AiError["kind"],
    message: string,
    extra: { status?: number; retryAfter?: string; answered: boolean; transportCode?: string; detail?: string },
  ) {
    super(provider, kind, message, extra.status);
    this.name = "TranscriptionError";
    this.answered = extra.answered;
    if (extra.retryAfter !== undefined) this.retryAfter = extra.retryAfter;
    if (extra.transportCode !== undefined) this.transportCode = extra.transportCode;
    if (extra.detail !== undefined) this.detail = extra.detail;
  }
}

const RETRY_AFTER_SECONDS = /^\d{1,7}$/;

/** A `retry-after` worth passing on: whole seconds, or a date `Date.parse` reads. Anything else is dropped. */
function retryAfterOf(header: string | null): string | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (RETRY_AFTER_SECONDS.test(value)) return value;
  return value.length <= 64 && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function transportCodeOf(err: unknown): string {
  if (!(err instanceof Error)) return "error";
  const code = (err as { code?: unknown }).code ?? (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? code : err.name;
}

/** A timeout fetch (or a dispatcher under it) reported itself, not only this call's own deadline. */
function isTimeout(err: unknown): boolean {
  const name = err instanceof Error || (typeof DOMException !== "undefined" && err instanceof DOMException) ? (err as Error).name : "";
  return name === "TimeoutError" || name === "AbortError";
}

/** A wait the deadline (or the caller) can cut short. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** The multipart form, field order fixed (the file last, which some servers need to stream it). */
export function transcriptionForm(request: TranscriptionRequest): FormData {
  const form = new FormData();
  if (request.model) form.append("model", request.model);
  form.append("response_format", request.responseFormat ?? "verbose_json");
  for (const g of request.timestampGranularities ?? []) form.append("timestamp_granularities[]", g);
  if (request.language) form.append("language", request.language);
  if (request.temperature !== undefined) form.append("temperature", String(request.temperature));
  if (request.prompt) form.append("prompt", request.prompt);
  form.append("file", request.file, request.fileName);
  return form;
}

/**
 * One transcription. Resolves with the 2xx body as text; throws a {@link TranscriptionError} for anything else, or
 * whatever the caller's own `signal` aborted with.
 */
export async function postTranscription(request: TranscriptionRequest, opts: TranscriptionOptions): Promise<TranscriptionAnswer> {
  const provider = (opts.provider ?? "stt").replace(/[^\w.-]/g, "") || "stt";
  const doFetch = opts.fetchImpl ?? fetch;
  const deadline = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
  const attempts = Math.max(1, opts.retry?.attempts ?? 1);
  const headers: Record<string, string> = request.apiKey ? { authorization: `Bearer ${request.apiKey}` } : {};

  for (let attempt = 1; ; attempt++) {
    let resp: Response;
    try {
      // A fresh form each attempt: a FormData body is read once.
      resp = await doFetch(request.url, {
        method: "POST",
        headers,
        body: transcriptionForm(request),
        signal,
        ...(opts.dispatcher ? { dispatcher: opts.dispatcher } : {}),
      } as RequestInit);
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      if (deadline.aborted || isTimeout(err)) throw new TranscriptionError(provider, "timeout", `${provider}_timeout`, { answered: false, transportCode: "timeout" });
      throw new TranscriptionError(provider, "upstream", `${provider}_unreachable`, { answered: false, transportCode: transportCodeOf(err) });
    }

    if (resp.ok) {
      try {
        return { contentType: resp.headers.get("content-type") ?? "", body: await resp.text() };
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        const late = deadline.aborted || isTimeout(err);
        throw new TranscriptionError(provider, late ? "timeout" : "upstream", `${provider}_${late ? "timeout" : "unreadable_response"}`, {
          status: resp.status, answered: true, transportCode: transportCodeOf(err),
        });
      }
    }

    const chars = Math.max(0, opts.errorBodyChars ?? 0);
    let detail: string | undefined;
    if (chars > 0) detail = (await resp.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, chars);
    else await resp.body?.cancel().catch(() => {});
    const retryAfter = retryAfterOf(resp.headers.get("retry-after"));
    const error = new TranscriptionError(provider, aiErrorKindForStatus(resp.status), `${provider}_${resp.status}`, {
      status: resp.status, answered: true, ...(retryAfter ? { retryAfter } : {}), ...(detail !== undefined ? { detail } : {}),
    });
    const wait = opts.retry && attempt < attempts && opts.retry.retryOn.includes(error.kind)
      ? aiRetryDelayMs(opts.retry, attempt - 1, retryAfter ?? null)
      : null;
    if (wait === null) throw error;
    try {
      await sleep(wait, signal);
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      throw new TranscriptionError(provider, "timeout", `${provider}_timeout`, { answered: false, transportCode: "timeout" });
    }
  }
}

/** One timed segment of a verbose answer, in Whisper's own field names; every field but the four is optional. */
export interface TranscriptionSegment {
  start: number;
  end: number;
  /** As the server wrote it, untrimmed. */
  text: string;
  avg_logprob?: number;
  no_speech_prob?: number;
  /** A diarizing server's label, a string or a number, as sent. */
  speaker?: string | number;
}

export interface TranscriptionWord {
  start: number;
  end: number;
  /** `word`, or `text` where a server names it so; untrimmed. */
  text: string;
  /** `probability`, else `confidence`. */
  confidence?: number;
  speaker?: string | number;
}

/** A transcription's answer, read once for every caller: what each then keeps is its own. */
export interface Transcription {
  /** The whole text, untrimmed; null when the answer carries none. */
  text: string | null;
  language: string | null;
  /** Seconds heard, when the server said and it is a non-negative number. */
  duration: number | null;
  /** Null when the answer has no `segments` array at all (a plain `json` answer); malformed entries are dropped. */
  segments: TranscriptionSegment[] | null;
  words: TranscriptionWord[] | null;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const labelOf = (v: unknown): string | number | undefined => (typeof v === "string" || finite(v) ? v : undefined);

/**
 * Read an answer: JSON (`json` or `verbose_json`) by its content type or its shape, plain text otherwise
 * (`response_format=text`). Null only for an answer that claims JSON and is not, which is the server's fault. A
 * segment or word that lacks finite times or a string text is dropped on its own: a server quirk costs timing, never
 * the transcript.
 */
export function readTranscription(answer: TranscriptionAnswer): Transcription | null {
  const json = answer.contentType.toLowerCase().includes("json") || /^\s*\{/.test(answer.body);
  if (!json) return { text: answer.body, language: null, duration: null, segments: null, words: null };
  let payload: unknown;
  try {
    payload = JSON.parse(answer.body);
  } catch {
    return null;
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const entries = (v: unknown) => (Array.isArray(v) ? v.map((e) => (typeof e === "object" && e !== null ? e : {}) as Record<string, unknown>) : null);

  const rawSegments = entries(record.segments);
  const segments = rawSegments
    ? rawSegments
        .filter((s) => finite(s.start) && finite(s.end) && typeof s.text === "string")
        .map((s): TranscriptionSegment => {
          const speaker = labelOf(s.speaker);
          return {
            start: s.start as number,
            end: s.end as number,
            text: s.text as string,
            ...(finite(s.avg_logprob) ? { avg_logprob: s.avg_logprob } : {}),
            ...(finite(s.no_speech_prob) ? { no_speech_prob: s.no_speech_prob } : {}),
            ...(speaker !== undefined ? { speaker } : {}),
          };
        })
    : null;

  const rawWords = entries(record.words);
  const words = rawWords
    ? rawWords
        .filter((w) => finite(w.start) && finite(w.end) && typeof (w.word ?? w.text) === "string")
        .map((w): TranscriptionWord => {
          const confidence = finite(w.probability) ? w.probability : finite(w.confidence) ? w.confidence : undefined;
          const speaker = labelOf(w.speaker);
          return {
            start: w.start as number,
            end: w.end as number,
            text: (w.word ?? w.text) as string,
            ...(confidence !== undefined ? { confidence } : {}),
            ...(speaker !== undefined ? { speaker } : {}),
          };
        })
    : null;

  return {
    text: typeof record.text === "string" ? record.text : null,
    language: typeof record.language === "string" ? record.language : null,
    duration: finite(record.duration) && record.duration >= 0 ? record.duration : null,
    segments,
    words,
  };
}
