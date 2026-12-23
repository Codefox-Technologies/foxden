/**
 * Shared by the page and the server, so it imports nothing server-only. The server keeps only the words.
 * 1. POST /api/meetings/tab: creates the meeting, live at once
 * 2. POST /api/meetings/<id>/tab/audio: one utterance as a 16 kHz mono 16-bit WAV, the rest in the query.
 * After a 503 or 502, send it again with the same id
 * 3. POST /api/meetings/<id>/tab: a heartbeat; `done: true` ends the meeting and starts its notes
 */
import type { Meeting, MeetingVisibility } from "../types";

export const TAB_SAMPLE_RATE = 16_000;
/**
 * How long an unbroken talker's words take to appear. Must stay under the 30 s the speech-to-text server takes
 * ahead of its long work.
 */
export const TAB_MAX_UTTERANCE_SEC = 8;
/** The bot-service's route holds the same cap (transcribeLive.ts). */
export const TAB_AUDIO_MAX_BYTES = 1024 * 1024;
export const TAB_MAX_LINE_CHARS = 4_000;
export const TAB_HEARTBEAT_MS = 20_000;
/**
 * After this the server ends the meeting with what it has. Long, because the page keeps listening through a
 * dropped connection.
 */
export const TAB_LOST_AFTER_MS = 30 * 60_000;
/** The notetaker's own cap (`maxMeetingSec` in bot-service/src/config.ts). */
export const TAB_MAX_SEC = 4 * 3600;

/** `tab` is everyone else, `mic` is this person. */
export type TabChannel = "tab" | "mic";

export interface StartTabCaptureRequest {
  title?: string;
  /** The org's default sharing when absent. */
  visibility?: MeetingVisibility;
}

export interface StartTabCaptureResponse {
  meeting: Meeting;
}

export interface TabAudioParams {
  /** Made by the page, so an utterance sent twice is stored once. */
  id: string;
  channel: TabChannel;
  /** Seconds from the start of the capture. */
  t: number;
  tEnd: number;
  elapsedSec: number;
}

export const tabAudioQuery = (p: TabAudioParams): string =>
  new URLSearchParams({
    id: p.id,
    channel: p.channel,
    t: p.t.toFixed(2),
    tEnd: p.tEnd.toFixed(2),
    elapsedSec: String(p.elapsedSec),
  }).toString();

export interface TabBeatRequest {
  elapsedSec: number;
  done?: boolean;
}

export interface TabCaptureResponse {
  /** The meeting is over on the server: stop capturing. */
  ended: boolean;
}
