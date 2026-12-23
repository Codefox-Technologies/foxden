import type { BotFailureCode } from "./worker/failureCode.js";
import type { UsageSummary } from "./worker/usage.js";
import type { OutboxStats } from "./outbox.js";

export type Platform = "google_meet" | "zoom" | "teams" | "unknown";

export type WorkerStatus =
  | "joining"
  | "waiting_admission"
  | "in_call"
  | "recording"
  | "done"
  | "failed";

/** Finished bots stay in the orchestrator's map for status queries, but hold no slot, no Chromium and no page. */
export const TERMINAL_STATUSES: ReadonlySet<WorkerStatus> = new Set(["done", "failed"]);

/**
 * The one definition of a running meeting: the admission gate, /health's `active`, Connect's refusal and the
 * beat fan-out must never disagree.
 */
export function isActive(handle: Pick<BotHandle, "status">): boolean {
  return !TERMINAL_STATUSES.has(handle.status);
}

/**
 * The first cause wins. The app keeps its own copy (lib/types.ts MEETING_END_REASONS) and drops a value it
 * does not know.
 * - alone: everyone else left.
 * - no_one_joined: nobody else came in time.
 * - call_ended: the platform's end screen, which does not tell a host ending the call from the bot being
 * removed.
 * - page_lost: the meeting page closed or crashed.
 * - stopped: Stop in the app, `@arctic leave`, or the length cap.
 */
export type EndReason = "alone" | "no_one_joined" | "call_ended" | "page_lost" | "stopped";

export interface MeetDeviceSnapshot {
  httpStatus: number;
  /** Its field 36, the reported bot flag; null when the body was unreadable. */
  flag: number | null;
}

export interface StatusDetails {
  endReason?: EndReason;
  meetDevice?: MeetDeviceSnapshot;
  transcriptHealth?: TranscriptHealth;
}

export type ChunkOutcome = "speech" | "no_speech" | "silence" | "lost";

/**
 * Sent with the terminal status, so a meeting with no transcript can say why: STT failed (`lost`), the capture
 * heard nothing (`silence`), or there were no words (`noSpeech`).
 */
export interface TranscriptHealth {
  speech: number;
  noSpeech: number;
  silence: number;
  lost: number;
}

export type TranscriptSource = "meet_captions" | "stt_mixed" | "stt_speaker";

export interface TranscriptSegment {
  /**
   * Stable, so the outbox's redelivery does not add the line twice. Unique within this bot only: callbacks.ts
   * prefixes the bot id.
   */
  id?: string;
  /** Seconds from the start of recording. */
  t: number;
  /**
   * Opaque and stable within this meeting; absent when only a name is known. Never parse it, and never put the
   * display label in its place.
   */
  speakerId?: string;
  speaker: string;
  text: string;
  /**
   * `meet_captions` is Google Meet's captions, `stt_mixed` speech-to-text on the call's mixed audio,
   * `stt_speaker` on one person's audio.
   */
  source?: TranscriptSource;
  /**
   * Seconds from the start of recording, only when the source measured it; the app otherwise estimates one
   * chunk. Two spans that intersect are people talking over each other.
   */
  tEnd?: number;
}

export interface BotSpec {
  botId: string;
  meetingId: string;
  meetingUrl: string;
  botName: string;
  platform: Platform;
  callbackUrl: string;
  /** The key of the app that started the bot (fleetTenants.ts). Absent: the fleet's own. */
  callbackSecret?: string;
  /** The only host this bot may call back, checked before every callback. Absent: unchecked. */
  callbackHost?: string;
  /** The app's own directory. Absent: config.recordingsDir. */
  recordingsDir?: string;
  /**
   * The address participants can open, unlike callbackUrl, which in production is an internal Docker URL.
   * Absent: callbackUrl.origin.
   */
  appUrl?: string;
  /**
   * Composed by the app (lib/utils.ts slugForMeeting) and posted verbatim, so the slug logic lives in one place.
   * Absent: `<appUrl>/?meeting=<id>`.
   */
  shareUrl?: string;
  /** Lets the `link` reply name who can open it. Absent means "org". */
  /**
   * Mirrors `Visibility` in `@codefox/shared/access`, the source of truth; this package cannot import it. Only
   * `chatCommands.linkReply` interprets it.
   */
  visibility?: "org" | "admins" | "private";
  /** A base64 data: URL, because this container shares no filesystem with the app. Absent: the shipped tile. */
  botImage?: string;
  /**
   * The tenant's own name and attribution, read before BRAND_NAME and BRAND_BYLINE. `byline: ""` means no
   * attribution. Absent: this box's env.
   */
  brandName?: string;
  byline?: string;
  /**
   * Posted on admission, before the greeting. Absent: the default notice, which an app too old to send the field
   * also gets. "": an admin turned it off.
   */
  recordingNotice?: string;
  /** Zoom only: typed when the link's `pwd` did not fill the field. A secret, never logged. */
  passcode?: string;
}

/** These resolve once the event is queued, not delivered (outbox.ts). */
export interface WorkerCallbacks {
  /** `reason` is what a person reads, `code` what an operator counts (worker/failureCode.ts). */
  status: (status: WorkerStatus, reason?: string, code?: BotFailureCode) => Promise<void>;
  transcript: (segment: TranscriptSegment) => Promise<void>;
  /** Participants' messages only: commands and the bot's own posts are filtered out before. */
  chat: (message: ChatMessageInfo) => Promise<void>;
  recording: (info: RecordingInfo) => Promise<void>;
  /** Names read off the roster; the app matches them (lib/participant-match.ts). Never logged here. */
  participants: (info: ParticipantsInfo) => Promise<void>;
  /** Whether the recording notice reached the chat. Once per join, and only when a notice is configured. */
  notice?: (delivered: boolean) => Promise<void>;
  /**
   * Notes a fact for the terminal status to carry; sends nothing. A side channel because worker/index.ts, which
   * reports "failed", never sees these.
   */
  detail?: (details: StatusDetails) => void;
  /**
   * Held until the terminal status is queued, so a failing usage report can never hold the status back; with no
   * terminal status, `flush` sends it.
   */
  usage?: (summary: UsageSummary) => void;
  /** Waits up to `ms` for every queued event to reach the app. Called once, after the worker has finished. */
  flush?: (ms: number) => Promise<OutboxStats>;
  onRecordingControl?: (control: RecordingControlFn) => void;
  onCameraBeat?: (fire: CameraBeatFn) => void;
  /** The rest of that call recorded silence, which the transcript alone cannot tell from a quiet room. */
  onCaptureStopped?: (at: number) => void;
}

/** The current roster at `capturedAt`; the app diffs snapshots into joins and leaves. */
export interface ChatMessageInfo {
  /**
   * For the outbox's redelivery. Not prefixed with the bot id: it is hashed from the line on the page, not
   * counted by this bot.
   */
  id: string;
  /** Absent when the sender could not be read. */
  sender?: string;
  text: string;
  /** Bot clock, ISO. */
  at: string;
}

export interface ParticipantsInfo {
  /** The bot's own name excluded. */
  present: string[];
  /** Bot clock, ISO. */
  capturedAt: string;
}

/**
 * The bytes are at `${botId}-${recordingId}.mp4`. A call can publish several, so the app keys them by
 * `recordingId`.
 */
export interface RecordingInfo {
  recordingId: string;
  /** Bot clock, ISO. */
  startedAt: string;
  durationSec: number;
  sizeBytes: number;
  /**
   * `video` is a playable segment (`.mp4`), and what an absent value means. `fullAudio` is the whole call's
   * `.flac` for the re-transcribe pass.
   */
  kind?: "video" | "fullAudio";
  /**
   * fullAudio only: how much later than the live chunk timeline the first sample is, in ms. The app shifts
   * re-transcribed times by it.
   */
  captureSkewMs?: number;
}

/** Absent until the worker is in the call: callers answer 409. */
export type RecordingControlFn = (
  action: "start" | "stop",
) => Promise<{ ok: boolean; note: string; state: "recording" | "stopped" | "off" }>;

/** `true` only when the page accepted the beat. A dead page is false, never the caller's problem. */
export type CameraBeatFn = (kind: "join" | "sting") => Promise<boolean>;

export interface BotHandle {
  id: string;
  meetingId: string;
  platform: Platform;
  status: WorkerStatus;
  startedAt: number;
  stop: () => void;
  controlRecording?: RecordingControlFn;
  /** May never be set; treat absence as nothing to beat. */
  fireCameraBeat?: CameraBeatFn;
}
