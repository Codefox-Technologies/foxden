/**
 * Shared types for the bot-service and its workers — plus the two tiny
 * predicates that read them, which belong to the vocabulary rather than to any
 * one caller (see isActive).
 */

import type { BotFailureCode } from "./worker/failureCode.js";
import type { UsageSummary } from "./worker/usage.js";
import type { OutboxStats } from "./outbox.js";

export type Platform = "google_meet" | "zoom" | "teams" | "unknown";

export type WorkerStatus =
  | "joining"
  | "waiting_admission" // clicked "Ask to join" — waiting for the host to admit
  | "in_call"
  | "recording"
  | "done"
  | "failed";

/**
 * A worker that has ended. Finished bots linger in the orchestrator's map
 * briefly so status queries still answer, but they hold nothing live: no
 * concurrency slot, no Chromium, no page.
 */
export const TERMINAL_STATUSES: ReadonlySet<WorkerStatus> = new Set(["done", "failed"]);

/**
 * Is this handle still a LIVE meeting? The single definition behind every
 * "how many meetings are running" question in the service: the maxConcurrent
 * admission gate, /health's `active`, the Connect flow's "a meeting is in
 * progress" refusal, and the camera-beat fan-out. They must never disagree.
 */
export function isActive(handle: Pick<BotHandle, "status">): boolean {
  return !TERMINAL_STATUSES.has(handle.status);
}

/**
 * Why a call the bot was in ended, as the bot saw it. The first cause wins.
 * The app keeps its own copy of this list (lib/types.ts MEETING_END_REASONS)
 * and drops a value it does not know.
 *  - alone: everyone else left, and the bot followed after its short grace.
 *  - no_one_joined: nobody else came within the no-one-joined grace.
 *  - call_ended: the platform's end screen; the host ended the call or removed
 *    the bot, which that screen does not tell apart.
 *  - page_lost: the meeting page closed or crashed under the bot.
 *  - stopped: asked to leave: Stop in the app, `@arctic leave` in the chat, or
 *    the meeting length cap.
 */
export type EndReason = "alone" | "no_one_joined" | "call_ended" | "page_lost" | "stopped";

/** Meet's answer to the bot's device registration (join/meetDeviceSignal.ts). */
export interface MeetDeviceSnapshot {
  /** HTTP status of the CreateMeetingDevice response. */
  httpStatus: number;
  /** Its field 36, the reported bot flag; null when the body was unreadable. */
  flag: number | null;
}

/** What a terminal status says about how the meeting went, beside its code. */
export interface StatusDetails {
  endReason?: EndReason;
  meetDevice?: MeetDeviceSnapshot;
  transcriptHealth?: TranscriptHealth;
}

/** What one audio chunk came to in the transcription loop (worker/transcribe.ts). */
export type ChunkOutcome = "speech" | "no_speech" | "silence" | "lost";

/**
 * How many of a call's audio chunks came to each ChunkOutcome. Sent with the
 * terminal status so a meeting with no transcript can say why: STT failed
 * (`lost`), the capture heard nothing (`silence`, digital silence skipped
 * before STT), or STT heard audio with no words in it (`noSpeech`).
 */
export interface TranscriptHealth {
  speech: number;
  noSpeech: number;
  silence: number;
  lost: number;
}

/** Where a transcript line's words came from (see TranscriptSegment.source). */
export type TranscriptSource = "meet_captions" | "stt_mixed" | "stt_speaker";

export interface TranscriptSegment {
  /**
   * Stable id for this segment (e.g. the chunk index), so the outbox's
   * at-least-once redelivery (outbox.ts) dedups instead of double-appending on
   * the app side. Unique within this bot only: callbacks.ts prefixes it with
   * the bot id on the wire, so a rejoin's fresh bot cannot collide with it.
   */
  id?: string;
  /** seconds from the start of recording */
  t: number;
  /**
   * Opaque speaker identity, stable within this meeting when the capture lane can
   * provide one (for example a Meet CSRC). Absent on legacy/name-only lanes.
   * Consumers must not parse it or substitute the display label for it.
   */
  speakerId?: string;
  /** Human-readable label; retained even when speakerId is present. */
  speaker: string;
  text: string;
  /**
   * Where the words came from, stored and shown on every line:
   * `meet_captions` is Google Meet's live captions, `stt_mixed` the bot's own
   * speech to text on the call's mixed audio, `stt_speaker` its speech to text
   * on one person's audio (Meet's per-participant lane).
   */
  source?: TranscriptSource;
  /**
   * Seconds from the start of recording at which this segment's audio ended,
   * when the source measured it — word timing on the mixed path, or the exact
   * span of a per-participant utterance. Absent on untimed backends; the app
   * then estimates one chunk. Two segments whose spans intersect are people
   * talking over each other, which is the thing this field exists to say.
   */
  tEnd?: number;
}

/** What the orchestrator hands a worker to drive one meeting. */
export interface BotSpec {
  botId: string;
  meetingId: string;
  meetingUrl: string;
  botName: string;
  platform: Platform;
  callbackUrl: string;
  /**
   * User-visible app origin (e.g. https://meet.example.com). Distinct from
   * callbackUrl, which in prod is an internal Docker URL. The `@arctic link`
   * chat reply builds its transcript link from this, so it must be a URL any
   * meeting participant can open. Absent = fall back to callbackUrl.origin
   * (dev/legacy path only).
   */
  appUrl?: string;
  /**
   * Precomputed human-friendly share URL for this meeting (`<appUrl>/m/<slug>`).
   * The app composes it at dispatch — the bot posts it verbatim in reply to
   * `@arctic link`, so slug logic lives in one place (see lib/utils.ts:
   * slugForMeeting) instead of being duplicated across the app and worker.
   * Absent = worker falls back to the older `<appUrl>/?meeting=<id>` shape.
   */
  shareUrl?: string;
  /**
   * Effective visibility of this meeting. Threaded through so the worker's
   * `link` reply can name the audience — "internal" or "private" — instead of
   * silently posting a URL the rest of the call can't use.
   * Defaults to "org" when absent.
   */
  /**
   * Sharing level, mirroring `Visibility` in `@codefox/shared/access`.
   *
   * Spelled out rather than imported: bot-service is its own deployable with
   * its own package.json and no dependency on the monorepo's shared package,
   * and adding one to carry a three-string union would be the wrong trade. The
   * app-side type is the source of truth; `chatCommands.linkReply` is the only
   * place this value's meaning is interpreted here.
   */
  visibility?: "org" | "admins" | "private";
  /**
   * This tenant's camera-tile picture, inline as a base64 data: URL.
   *
   * Multi-tenant installs let an org set its own notetaker face (app-side
   * Settings → Notetaker); it arrives on the dispatch rather than as a file
   * because this container shares no filesystem with the app. Absent — the
   * common case — means the shipped tile art, unchanged.
   */
  botImage?: string;
  /**
   * This tenant's product name and attribution, from the app's org branding.
   * The greeting ("Hi, I'm …") and the tile's name and byline read these
   * before this box's own BRAND_NAME / BRAND_BYLINE env, so a client that
   * branded itself in Settings is not introduced as Arctic "by Codefox".
   * `byline: ""` means no attribution. Absent = this box's env.
   */
  brandName?: string;
  byline?: string;
  /**
   * Things the meeting's owner parked for their next call (Arctic's reminder
   * tools). Posted into the meeting chat once, right after the greeting, in
   * the order they were parked. Absent/empty for almost every dispatch.
   */
  reminders?: string[];
  /**
   * The install's recording notice (Settings → Install → Notetaker), posted
   * into the meeting chat on admission, before the greeting. Absent = the
   * default notice (DEFAULT_RECORDING_NOTICE in worker/chatGreeting.ts), which
   * is also what an app too old to send the field gets; "" = an admin turned
   * it off. See buildRecordingNotice.
   */
  recordingNotice?: string;
  /**
   * The meeting's numeric passcode, when the user typed one into Arctic. Zoom
   * only: typed into the pre-join passcode field when the link's `pwd` did not
   * fill it. A secret — never logged.
   */
  passcode?: string;
}

/**
 * The callbacks a worker emits back to the app, via callbacks.ts. The event
 * callbacks resolve once the event is queued, not delivered (outbox.ts).
 */
export interface WorkerCallbacks {
  /**
   * Report a lifecycle change. `reason` carries a human message for `failed`,
   * and `code` the same failure as a queryable value (worker/failureCode.ts) —
   * the prose is what a user reads, the code is what an operator counts.
   */
  status: (status: WorkerStatus, reason?: string, code?: BotFailureCode) => Promise<void>;
  transcript: (segment: TranscriptSegment) => Promise<void>;
  /**
   * Persist one in-call chat message into the meeting record (issue #502).
   * Only participant messages arrive here — commands and the bot's own posts
   * are filtered upstream (chatCommands loop / readChat).
   */
  chat: (message: ChatMessageInfo) => Promise<void>;
  /** Announce a finished screen recording (served back over GET /recordings). */
  recording: (info: RecordingInfo) => Promise<void>;
  /**
   * Announce a fresh batch of names the bot scraped from the meeting UI's
   * roster. The app reconciles them against `invitedAttendees`; see
   * lib/participant-match.ts. Names are never logged in bot-service.
   */
  participants: (info: ParticipantsInfo) => Promise<void>;
  /**
   * Whether the recording notice (ARC-75) reached the meeting chat. Sent once
   * per join, and only when a notice is configured. Optional so a test double
   * that does not care about it need not implement it.
   */
  notice?: (delivered: boolean) => Promise<void>;
  /**
   * Note a fact for the terminal status ("done" or "failed") to carry: why the
   * call ended, Meet's device answer. Sends nothing by itself, and a later
   * note replaces the same key. A side channel rather than a status argument
   * because "failed" is reported by worker/index.ts, which never sees them.
   */
  detail?: (details: StatusDetails) => void;
  /**
   * This meeting's resource summary (worker/usage.ts), sent once. It is held
   * until the terminal status is queued and goes out after it, so a slow or
   * failing usage report can never hold back the status; with no terminal
   * status at all, `flush` sends it.
   */
  usage?: (summary: UsageSummary) => void;
  /**
   * End of meeting: wait up to `ms` for every queued event to reach the app,
   * then report the delivery counts. Called once, by worker/index.ts, after
   * the worker has finished. Optional so a test double need not queue.
   */
  flush?: (ms: number) => Promise<OutboxStats>;
  /**
   * Hand the orchestrator a live recorder toggle once the RecordingController
   * exists (in-call). The server stores it on the BotHandle so an app request
   * (POST /bots/:id/recording) can start/stop the recording from the UI.
   */
  onRecordingControl?: (control: RecordingControlFn) => void;
  /**
   * Hand the orchestrator a camera-beat trigger once there is a live page to
   * fire it at (in-call). The server stores it on the BotHandle so
   * POST /debug/camera-beat can replay the tile's motion on demand.
   */
  onCameraBeat?: (fire: CameraBeatFn) => void;
  /**
   * Hand the orchestrator the tile's PRESENTATION control once there is a live
   * page (in-call), on boxes where the primitive is enabled. The server stores
   * it on the BotHandle so POST /bots/:id/presentation can target this one
   * meeting. Absent everywhere else, which is what makes the feature's absence
   * indistinguishable from a build without it.
   */
  onCameraPresent?: (control: CameraPresentationControl) => void;
  /**
   * Tell the orchestrator when audio capture stopped without being asked
   * (worker/audio.ts), once the recorder is down. The rest of that call
   * recorded silence, which the transcript alone cannot tell from a quiet room.
   */
  onCaptureStopped?: (at: number) => void;
}

/** One roster scrape's payload — the CURRENT roster at `capturedAt`. The app
 * diffs successive snapshots to build each person's join/leave/rejoin timeline. */
/** One captured in-call chat message, as shipped to the app's webhook. */
export interface ChatMessageInfo {
  /**
   * Stable dedup id, so the outbox's at-least-once redelivery is a no-op
   * app-side. Not bot-prefixed, unlike a segment id: it is hashed from the
   * line read off the meeting UI, not counted by this bot.
   */
  id: string;
  /** Sender display name; omitted when the module couldn't attribute it. */
  sender?: string;
  text: string;
  /** ISO of when the bot read the message (bot clock). */
  at: string;
}

export interface ParticipantsInfo {
  /** Everyone visible in the meeting UI right now (the bot's own name excluded). */
  present: string[];
  /** ISO of when the scrape ran (bot clock). */
  capturedAt: string;
}

/**
 * Metadata for ONE finished meeting recording segment; the bytes live on the
 * bot-service at `${botId}-${recordingId}.mp4`. A call can publish several of
 * these (one per start/stop), so the app keys them by `recordingId`.
 */
export interface RecordingInfo {
  /** Segment id — matches the file the app fetches back (see server.ts). */
  recordingId: string;
  /** ISO of when this segment started recording (bot clock). */
  startedAt: string;
  durationSec: number;
  sizeBytes: number;
  /**
   * What kind of file this is: a screen-recording segment (`.mp4`, the
   * default, what every recording published before the field existed is), or
   * the whole call's audio (`.flac`, worker/fullAudio.ts) the app runs the
   * post-meeting re-transcribe pass on. The app files the two apart: video
   * joins the meeting's playable recordings, full audio goes to its queue.
   */
  kind?: "video" | "fullAudio";
  /**
   * fullAudio only: how much LATER than the live chunk timeline this file's
   * first sample is, in ms (this capture's start minus the chunk recorder's).
   * The app shifts re-transcribed times by it to re-attribute speakers against
   * the live transcript's clock.
   */
  captureSkewMs?: number;
}

/**
 * Toggle the in-call screen recorder on a live worker. Returns a human note the
 * caller can surface (e.g. "Already recording."). Present on a handle only once
 * the worker is in the call and has wired its RecordingController; absent means
 * the bot isn't ready (or is a mock) — the caller should treat that as a 409.
 */
export type RecordingControlFn = (
  action: "start" | "stop",
) => Promise<{ ok: boolean; note: string; state: "recording" | "stopped" | "off" }>;

/**
 * Ask a live worker's camera tile to play a beat (worker/camera.ts). `true`
 * means the page accepted it; `false` means the tile was unavailable or busy.
 * A dead page is reported as false rather than becoming the caller's problem.
 * Present on a handle only once the worker is in the call with a page to talk to.
 */
export type CameraBeatFn = (kind: "join" | "sting") => Promise<boolean>;

/**
 * One PRESENTATION handed to a live tile: a clip fetched from an absolute URL
 * on this service's origin, resting on a shipped card. See worker/camera.ts for
 * the engine, and note what is NOT here — nothing about who asked for it, what
 * is in it, or which product built it. The primitive is generic by construction.
 */
export interface CameraPresentation {
  id: string;
  clipUrl: string;
  endCardUrl: string;
  holdMs: number;
}

/** What a live tile answers when asked to present. See worker/camera.ts. */
export type CameraPresentResult = "scheduled" | "unknown" | "busy" | "unavailable";

/**
 * Hold a clip ready on a live worker's tile, and play it.
 *
 * Two calls rather than one because there is a HUMAN between them: register is
 * where the bytes are fetched into the page, and present is the moment an
 * operator decides a meeting should see it. They are deliberately not advisory
 * (unlike CameraBeatFn) — a client-visible action reports what actually
 * happened. Present on a handle only once the worker is in-call with a page,
 * and only where the primitive is enabled.
 */
export interface CameraPresentationControl {
  register: (presentation: CameraPresentation) => Promise<boolean>;
  present: (id: string) => Promise<CameraPresentResult>;
}

export interface BotHandle {
  id: string;
  meetingId: string;
  platform: Platform;
  status: WorkerStatus;
  startedAt: number;
  stop: () => void;
  /** Set by the worker once its recorder exists; drives POST /bots/:id/recording. */
  controlRecording?: RecordingControlFn;
  /**
   * Set by the worker once it is in-call; drives POST /debug/camera-beat.
   * Optional in both senses — a handle may not have one yet (or ever, on the
   * mock worker), and callers must treat its absence as "nothing to beat".
   */
  fireCameraBeat?: CameraBeatFn;
  /**
   * Set by the worker once it is in-call AND the targeted presentation
   * primitive is enabled on this box; drives POST /bots/:id/presentation.
   * Absent is the normal state — the primitive is default-off — and callers
   * must report that as "this bot cannot present", never guess around it.
   */
  presentCamera?: CameraPresentationControl;
}
