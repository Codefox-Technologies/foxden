import { transcribeWithHttp } from "./http.js";

/** `prompt` is not sent: the Parakeet server takes none. */
export interface TranscribeHints {
  prompt?: string;
}

/** Seconds from the chunk start. `text` carries the word's punctuation. */
export interface SttWord {
  start: number;
  end: number;
  text: string;
  /** 0 to 1. */
  confidence?: number;
  /**
   * The backend's own label, stable only within one request: a boundary hint, never an identity
   * (../attribution.ts).
   */
  speaker?: string;
}

/** Seconds from the chunk start. How long a piece is depends on the backend. */
export interface SttSegment {
  start: number;
  end: number;
  text: string;
  /** As SttWord.speaker: local to the request. */
  speaker?: string;
}

/**
 * `segments` and `words` are absent when the backend cannot time its output; the whole chunk is then
 * attributed as one.
 */
export interface SttResult {
  text: string;
  segments?: SttSegment[];
  words?: SttWord[];
  /** `text` is empty because nothing was heard back, not because the audio was silent. */
  failed?: true;
  /**
   * True when the server turned the request away before decoding, or nothing answered; false for a 500, any
   * other 4xx and a client timeout.
   */
  retryable?: boolean;
  retryAfterMs?: number;
  failure?: string;
}

export type Transcriber = (wavPath: string, hints?: TranscribeHints) => Promise<SttResult>;

export function getTranscriber(): Transcriber {
  return transcribeWithHttp;
}
