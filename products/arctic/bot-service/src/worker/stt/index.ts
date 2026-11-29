import { transcribeWithHttp } from "./http.js";

/**
 * STT seam. A transcriber turns one finished audio chunk (a WAV file path) into
 * text; the transcription loop in ../transcribe.ts owns chunking, ordering, and
 * speaker tagging. One backend: the stack's own `stt` service (Parakeet) over
 * HTTP (./http.ts) — on-box whisper.cpp and Deepgram were removed in #1009.
 */
/** Optional per-chunk hints. `prompt` was a Whisper-style decoder bias; the
 * bundled Parakeet server takes none, so ./http.ts no longer sends it. The
 * field stays so existing callers compile unchanged. */
export interface TranscribeHints {
  prompt?: string;
}

/**
 * One word of a chunk's transcript, in seconds from the chunk start.
 *
 * Words are what let the transcription loop attribute speech at the resolution
 * the speaker timeline actually has (Meet's contributing-source samples arrive
 * ~20 times a second): a turn change lands on the word it happened at instead
 * of at the nearest phrase boundary. `text` carries the word's punctuation
 * ("great,") so joining words with spaces reads as the backend's transcript.
 */
export interface SttWord {
  start: number;
  end: number;
  text: string;
  /** Backend confidence in [0, 1], when it reports one. */
  confidence?: number;
  /**
   * The backend's OWN acoustic speaker label for this word (a diarizing
   * server's `SPEAKER_00`; the bundled Parakeet server sends none). Stable only
   * within one request — chunk N's "0" and chunk N+1's "0" are unrelated — so
   * it is a boundary hint, never an identity. See ../attribution.ts.
   */
  speaker?: string;
}

/** One timed piece of a chunk's transcript, in seconds from the chunk start.
 * Granularity is backend-defined (the bundled server emits phrase-level segments);
 * the transcription loop only needs boundaries good enough to attribute each
 * piece against the speaker timeline when no word timing is available. */
export interface SttSegment {
  start: number;
  end: number;
  text: string;
  /** Backend acoustic label, request-local — same caveat as SttWord.speaker. */
  speaker?: string;
}

/**
 * A chunk's transcript. `segments` and `words` are present only when the
 * backend can time its output; callers must treat both as advisory and keep
 * whole-chunk behavior when they are absent — that IS the fallback for
 * timing-blind backends. When both are present, `words` is the finer signal
 * and `segments` group them into phrases.
 */
export interface SttResult {
  text: string;
  segments?: SttSegment[];
  words?: SttWord[];
  /**
   * The request failed (network, timeout, or a non-2xx after any downgrade),
   * so `text` is empty because nothing was heard back, not because the audio
   * was silent. Callers that only read `text` keep treating it as empty.
   */
  failed?: true;
  /**
   * Set with `failed`: whether sending the same chunk again can succeed
   * without decoding it twice. True when the server turned the request away
   * before decoding (503, 429, 502, 504) or nothing answered (connection
   * refused or reset); false for a 500, any other 4xx and a client timeout.
   */
  retryable?: boolean;
  /** Set with `retryable` when the server said how long to wait (Retry-After). */
  retryAfterMs?: number;
  /** Set with `failed`: the HTTP status or transport error, for a log line. */
  failure?: string;
}

export type Transcriber = (wavPath: string, hints?: TranscribeHints) => Promise<SttResult>;

export function getTranscriber(): Transcriber {
  return transcribeWithHttp;
}
