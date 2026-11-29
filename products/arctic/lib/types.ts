import {
  canView as sharedCanView,
  effectiveVisibility,
  type Role,
  type Visibility,
} from "@codefox/shared/access";

export type Platform = "google_meet" | "zoom" | "teams" | "unknown";

/**
 * Lifecycle of a bot-recorded meeting. The bot does the recording remotely, so
 * the states track the bot's journey rather than a local recorder.
 */
export type MeetingStatus =
  | "upcoming" // imported from calendar, bot NOT yet dispatched (botId === null)
  | "scheduled" // bot dispatched, not yet in the call (strictly implies botId != null)
  | "joining" // bot is opening the meeting / in the green room
  | "waiting_admission" // asked to join — waiting for the host to admit the bot
  | "in_call" // bot admitted, call in progress
  | "recording" // actively recording + transcribing
  | "done" // call ended, recording finalized
  | "failed" // bot couldn't join or errored
  | "cancelled" // calendar event was cancelled before dispatch (terminal)
  | "not_recorded"; // the call happened, Arctic never recorded it (terminal)

/**
 * WHY a meeting ended in `failed`, as a queryable value rather than prose.
 *
 * Arctic fails one meeting in six and could not say why: the only record was a
 * clamped human sentence in `failureReason`. Every member below
 * is an existing branch — nine mirror the bot-service's own union
 * (`bot-service/src/worker/failureCode.ts`, spelled out again here because that
 * service is a separate deployable the app imports nothing from), and two are
 * raised app-side, where the bot never ran at all.
 *
 * `unknown` is the residual, and the number worth watching: it is the share of
 * failures the code cannot yet name.
 */
export type MeetingFailureCode =
  // Raised by the bot-service worker (see its failureCode.ts for each).
  | "auth_expired"
  | "join_blocked"
  | "admission_denied"
  | "admission_timeout"
  | "bad_link"
  | "prejoin_timeout"
  | "platform_error"
  | "capture_failed"
  | "unknown"
  // Raised app-side: no bot was ever dispatched inside the grace window
  // (lib/sync.ts, db.ts reapStaleDispatchClaims).
  | "missed_join_window"
  // Raised app-side: the row was still active past the hard cap with nothing
  // captured since — the bot-service restarted or died under it
  // (db.ts markStuckMeetingsFailed).
  | "capture_interrupted";

export const MEETING_FAILURE_CODES: readonly MeetingFailureCode[] = [
  "auth_expired",
  "join_blocked",
  "admission_denied",
  "admission_timeout",
  "bad_link",
  "prejoin_timeout",
  "platform_error",
  "capture_failed",
  "unknown",
  "missed_join_window",
  "capture_interrupted",
];

/**
 * How a call the bot was in came to an end, as the bot saw it, from its
 * "done". Spelled out again from the bot-service's own union (`EndReason` in
 * `bot-service/src/types.ts`), for the same reason as the failure codes.
 *  - alone: everyone else left, and the bot followed after its short grace.
 *  - no_one_joined: nobody else came within the no-one-joined grace.
 *  - call_ended: the platform's end screen; the host ended the call or
 *    removed the bot, which that screen does not tell apart.
 *  - page_lost: the meeting page closed or crashed under the bot.
 *  - stopped: asked to leave: Stop in the app, `@arctic leave` in the chat,
 *    or the meeting length cap.
 */
export type MeetingEndReason = "alone" | "no_one_joined" | "call_ended" | "page_lost" | "stopped";

export const MEETING_END_REASONS: readonly MeetingEndReason[] = [
  "alone",
  "no_one_joined",
  "call_ended",
  "page_lost",
  "stopped",
];

/** An end reason off the wire, or undefined when it is not one of ours. */
export function normalizeEndReason(value: unknown): MeetingEndReason | undefined {
  return typeof value === "string" && (MEETING_END_REASONS as readonly string[]).includes(value)
    ? (value as MeetingEndReason)
    : undefined;
}

/**
 * How many of a call's audio chunks came to each outcome, from the bot's
 * terminal status (bot-service worker/transcribe.ts). `lost`: STT failed for
 * good. `silence`: the capture heard digital silence. `noSpeech`: STT heard
 * audio with no words in it. `speech`: became transcript. Lets a meeting with
 * no transcript say why instead of looking like a quiet call.
 */
export interface TranscriptHealth {
  speech: number;
  noSpeech: number;
  silence: number;
  lost: number;
}

/** Transcript health off the wire, or undefined unless all four are whole, non-negative counts. */
export function normalizeTranscriptHealth(value: unknown): TranscriptHealth | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  const keys = ["speech", "noSpeech", "silence", "lost"] as const;
  if (!keys.every((k) => Number.isInteger(v[k]) && (v[k] as number) >= 0 && (v[k] as number) <= 1_000_000)) {
    return undefined;
  }
  return { speech: v.speech as number, noSpeech: v.noSpeech as number, silence: v.silence as number, lost: v.lost as number };
}

/**
 * Meet's answer to the bot's device registration at join (bot-service
 * `join/meetDeviceSignal.ts`). `flag` is that answer's field 36, which other
 * meeting-bot operators read as Google's "this is automated" flag: 0 for an
 * ordinary browser. A third party's inference, so telemetry and never a
 * decision. Null when the bot could not read the body.
 */
export interface MeetDeviceSnapshot {
  httpStatus: number;
  flag: number | null;
}

/**
 * A Meet device answer off the wire, or undefined. An HTTP status is a whole
 * number from 100 to 599; the flag is null or a whole number that fits in 32
 * bits (protobuf varints can be wider, but a value that large is not a flag).
 */
export function normalizeMeetDevice(value: unknown): MeetDeviceSnapshot | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { httpStatus, flag } = value as Record<string, unknown>;
  if (!Number.isInteger(httpStatus) || (httpStatus as number) < 100 || (httpStatus as number) > 599) {
    return undefined;
  }
  if (flag !== null && (!Number.isInteger(flag) || (flag as number) < 0 || (flag as number) > 0xffff_ffff)) {
    return undefined;
  }
  return { httpStatus: httpStatus as number, flag: flag as number | null };
}

/**
 * What one bot's meeting cost the bot-service box, read from its own cgroup
 * (bot-service `worker/usage.ts`) and sent once at teardown. Stored in
 * `bot_usage`. MB are MiB; a null peak is a reading that never succeeded.
 */
export interface BotUsage {
  wallSec: number;
  cpuSec: number;
  avgCores: number;
  peakWindowCores: number | null;
  peakMemMb: number | null;
  peakAnonMb: number | null;
  samples: number;
}

/** Generous ceilings: a day-long call on a 1,024-core box with 1 TiB of RAM. */
const USAGE_MAX_SEC = 86_400;
const USAGE_MAX_CORES = 1_024;
const USAGE_MAX_MB = 1_048_576;
const USAGE_MAX_SAMPLES = 1_000_000;

/**
 * A usage report off the wire, or null when any field is missing, of the
 * wrong kind or out of bounds. All or nothing: a half-read report would put a
 * zero where the meter said nothing.
 */
export function normalizeBotUsage(value: unknown): BotUsage | null {
  if (!value || typeof value !== "object") return null;
  const u = value as Record<string, unknown>;
  const num = (v: unknown, max: number): v is number =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max;
  const whole = (v: unknown, max: number): v is number => Number.isInteger(v) && num(v, max);
  const orNull = (v: unknown, ok: (v: unknown) => boolean) => v === null || ok(v);
  if (
    !num(u.wallSec, USAGE_MAX_SEC) ||
    !num(u.cpuSec, USAGE_MAX_SEC * USAGE_MAX_CORES) ||
    !num(u.avgCores, USAGE_MAX_CORES) ||
    !orNull(u.peakWindowCores, (v) => num(v, USAGE_MAX_CORES)) ||
    !orNull(u.peakMemMb, (v) => whole(v, USAGE_MAX_MB)) ||
    !orNull(u.peakAnonMb, (v) => whole(v, USAGE_MAX_MB)) ||
    !whole(u.samples, USAGE_MAX_SAMPLES)
  ) {
    return null;
  }
  return {
    wallSec: u.wallSec,
    cpuSec: u.cpuSec,
    avgCores: u.avgCores,
    peakWindowCores: u.peakWindowCores as number | null,
    peakMemMb: u.peakMemMb as number | null,
    peakAnonMb: u.peakAnonMb as number | null,
    samples: u.samples,
  };
}

/**
 * Who can see a meeting within its org.
 *
 * **This is now the suite-wide ladder**, not an Arctic-local union: `org` |
 * `admins` | `private`, defined once in `@codefox/shared/access` and shared with
 * Corsac's documents. Arctic had the only visibility model in the suite and it
 * had two rungs; the middle one ("share with admins only") is the rung a person
 * reaches for when a call is not org business but is not personal either — a
 * performance conversation, a candidate debrief.
 *
 * The two original rungs keep their exact meanings, so no stored row changes
 * behaviour: `org` is visible to everyone in the org, and `private` is visible
 * only to its owner (`createdBy`) and the people named on the invite — with no
 * admin override, because personal calls stay personal.
 *
 * Kept as a named alias rather than replaced outright: `MeetingVisibility` reads
 * better at Arctic's own call sites, and the alias is what makes the parity test
 * able to prove Arctic did not re-declare the union.
 */
export type MeetingVisibility = Visibility;

/** How a meeting came to exist: a manual dispatch, calendar auto-join, or a recording imported after the fact. */
export type MeetingSource = "manual" | "calendar" | "import";

/**
 * A connection-level policy for which calendar meetings the bot auto-joins.
 * Evaluated against a meeting's organizer/RSVP by `decideAutoJoin`
 * (`lib/auto-join.ts`); `"none"` still imports meetings (so per-meeting
 * override can opt one in) but never dispatches on its own.
 */
export type AutoJoinRule =
  | "all"
  | "organizer_only"
  | "none";

/** A per-meeting record/don't-record override, set from the calendar popover. */
export type AutoJoinOverride = "join" | "skip";

/** All rule values, in picker/validation order (API request-body validation + Settings picker). */
export const AUTO_JOIN_RULES: readonly AutoJoinRule[] = [
  "all",
  "organizer_only",
  "none",
];

/** Product-voice copy for the auto-join rule picker (Settings) and any rule-explaining UI. */
export const AUTO_JOIN_RULE_META: Record<
  AutoJoinRule,
  { label: string; description: string }
> = {
  all: {
    label: "All meetings",
    description: "Join every meeting with a video link, except internal ones you do not organize",
  },
  organizer_only: {
    label: "Meetings I organize",
    description: "Join only meetings where you are the organizer",
  },
  none: {
    label: "None",
    description: "Never join automatically: opt in per meeting",
  },
};

/**
 * A connection-level policy for which calendar meetings are shared with the org
 * as they are imported. Evaluated against the event's attendees by
 * `decideAutoShare` (`lib/auto-share.ts`) at import time only — it never
 * re-decides an existing meeting, so answering it can't retroactively expose
 * anything already recorded. `null` (the column's state until the user answers)
 * reads as `"none"`: nobody is ever opted in silently.
 */
export type AutoShareRule = "internal" | "all" | "none";

/** All rule values, in picker/validation order (API request-body validation + Settings picker). */
export const AUTO_SHARE_RULES: readonly AutoShareRule[] = [
  "internal",
  "all",
  "none",
];

/** Product-voice copy for the auto-share rule picker (Settings, first-run card). */
export const AUTO_SHARE_RULE_META: Record<
  AutoShareRule,
  { label: string; description: string }
> = {
  internal: {
    label: "Meetings with teammates",
    description: "Share when someone from your domain is on the call",
  },
  all: {
    label: "Every meeting",
    description: "Share everything the bot joins from your calendar",
  },
  none: {
    label: "Nothing",
    description: "Keep them to yourself: share one at a time",
  },
};

/**
 * Which identity provider a calendar connection authenticates against.
 *
 * One connection per user: connecting a second provider REPLACES the first
 * (the `calendar_connections` row is keyed on `user_id`), so this is a single
 * value on the row and never a set.
 */
export type OAuthCalendarProvider = "google" | "microsoft";
/**
 * `ics` is a calendar connected by its private iCal address (`lib/calendar-ics.ts`):
 * no OAuth client and no consent screen, so it is not in `CALENDAR_PROVIDERS`,
 * which lists the providers a connect row sends to a consent screen.
 */
export type CalendarProvider = OAuthCalendarProvider | "ics";

/** The OAuth providers, in picker/validation order — Google first, as the original. */
export const CALENDAR_PROVIDERS: readonly OAuthCalendarProvider[] = ["google", "microsoft"];

/**
 * Markers in a connection's `grantedScopes` for the org calendar
 * (`lib/calendar-org.ts`): a Microsoft row the app provisioned itself and reads
 * with the tenant's application permission, not with a token the user granted.
 * Neither can collide with a real scope: Entra echoes `Calendars.Read`, Google
 * full URLs. `ORG_CALENDAR_OPTED_OUT` is a row kept only so the sweep does not
 * provision the person again; every reader treats it as no connection.
 */
export const ORG_CALENDAR_SCOPE = "org:Calendars.Read";
export const ORG_CALENDAR_OPTED_OUT = "org:opted-out";

/**
 * Product-voice copy for the connect rows and the connected panel title
 * (Settings). Lives here rather than in the component because both the client
 * components and the server-side status route need the same words.
 */
export const CALENDAR_PROVIDER_META: Record<
  CalendarProvider,
  { label: string; description: string }
> = {
  google: {
    label: "Google Calendar",
    description: "Read-only access to your events. You choose which meetings it joins on the next screen.",
  },
  microsoft: {
    label: "Microsoft 365 Calendar (experimental)",
    description: "Read-only access to your Outlook events. You choose which meetings it joins on the next screen.",
  },
  ics: {
    label: "Calendar link",
    description: "Synced from your calendar's private iCal address. No sign-in with Google or Microsoft needed.",
  },
};

/**
 * A person invited to a calendar-sourced meeting, snapshot at dispatch time.
 * Rides on Meeting.data (JSONB) — no schema migration. Absent on legacy meetings
 * and on the manual NewMeetingDialog path (both cases leave the field undefined,
 * not empty array).
 */
export interface InvitedAttendee {
  email: string;
  displayName?: string;
  responseStatus: "needsAction" | "declined" | "tentative" | "accepted";
  /** True when the attendee's email domain matches the dispatching org. */
  isOrgMember: boolean;
  /** users.id when the email matches a users row (cross-referenced at dispatch). */
  userId?: string;
  /** users.image when known — same lookup that populates userId. */
  image?: string;
}

/** Where a transcript line's words came from. */
export type TranscriptSource = "meet_captions" | "stt_mixed" | "stt_speaker";

const TRANSCRIPT_SOURCES: readonly TranscriptSource[] = ["meet_captions", "stt_mixed", "stt_speaker"];

export function normalizeTranscriptSource(value: unknown): TranscriptSource | undefined {
  return (TRANSCRIPT_SOURCES as readonly unknown[]).includes(value) ? (value as TranscriptSource) : undefined;
}

export interface TranscriptSegment {
  id: string;
  /** seconds from start of recording */
  t: number;
  /**
   * Opaque speaker identity, stable within this meeting when the source exposes
   * one. Optional for legacy/name-only segments; never synthesized from speaker.
   */
  speakerId?: string;
  /** Human-readable display label retained alongside the opaque identity. */
  speaker: string;
  text: string;
  /**
   * Where the words came from: `meet_captions` is Google Meet's live captions,
   * `stt_mixed` Arctic's speech to text on the call's audio, `stt_speaker` its
   * speech to text on one person's own audio (Meet's per-participant lane).
   * Absent on rows written before sources were recorded; every one of those
   * came from Arctic's speech to text. Shown on every turn.
   */
  source?: TranscriptSource;
  /**
   * Seconds from start of recording at which the segment's audio ended, when
   * the bot measured it — word timing on the mixed path, or the exact span of
   * a per-participant utterance. Absent on legacy rows and untimed backends;
   * readers estimate one chunk (lib/transcript-turns.ts). Two segments whose
   * spans intersect are people talking over each other.
   */
  tEnd?: number;
}

/**
 * One in-call chat message a participant typed, captured by the bot and stored
 * in `meeting_chat_messages` (#502). Mirrors TranscriptSegment: `t` is seconds
 * from the meeting's start, `at` the bot-clock ISO it was read at. Commands and
 * the bot's own posts are filtered bot-side and never stored.
 */
export interface MeetingChatMessage {
  id: string;
  /** seconds from start of the meeting (derived from `at` at insert). */
  t: number;
  /** ISO of when the bot read the message (bot clock). */
  at?: string;
  /** Sender display name when the bot could attribute the line. */
  sender?: string;
  text: string;
}

/**
 * Normalize an untrusted optional speaker id at the webhook boundary.
 *
 * IDs are deliberately opaque, but they still become durable database keys.
 * Keep the accepted surface small: enough room for Meet resource names and
 * namespaced CSRCs, while rejecting control characters and unbounded payloads.
 */
/**
 * Normalize an untrusted optional segment end at the webhook boundary: a
 * finite number no earlier than the start and no more than an hour past it
 * (a chunk is 15s; a lane utterance is capped well under a minute). Anything
 * else is dropped and the reader falls back to the one-chunk estimate.
 */
export function normalizeSegmentEnd(t: number, value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  if (value < t || value - t > 3600) return undefined;
  return value;
}

export function normalizeSpeakerId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 256 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export interface ActionItem {
  /** `ai_` plus a hash of the normalised text (lib/action-items.ts), so a re-run
   *  of Enhance gives the same item the same id. Older summaries hold
   *  positional ids (`ai_0`) until their next run. */
  id: string;
  text: string;
  owner?: string;
  /** The owner's email, only when it is one of the meeting's invitees. */
  ownerEmail?: string;
  /** The day the meeting named for it, `YYYY-MM-DD`, only when it named one. */
  due?: string;
  /** `before` for a deadline ("by Friday"), `on` for the day it happens. Set only with `due`. */
  dueKind?: "on" | "before";
  done: boolean;
}

/** One turn of the Ask chat, sent back to the server so follow-up questions
 *  ("what about the second one?") resolve against the earlier exchange. */
export interface AskTurn {
  role: "user" | "assistant";
  content: string;
}

/** State of a queued/running/failed background enhancement (see Meeting.enhancement). */
export interface EnhancementState {
  state: "queued" | "running" | "failed";
  /** User-facing message (already friendly — see lib/ai-error-messages). Failed only. */
  error?: string;
  /** Codefox Admin → Usage, when the failure was Admin refusing Arctic: where it is changed. */
  adminUsageUrl?: string;
  /**
   * "notes": the job rewrites the notes only and keeps the summary, its ticks
   * and the CRM's copy (a template switch). Absent: notes and summary both.
   * Persisted so a retry or a restart runs the job it was queued as.
   */
  scope?: "notes";
  updatedAt: string;
}

export interface MeetingSummary {
  tldr: string;
  decisions: string[];
  actionItems: ActionItem[];
  topics: string[];
  /**
   * Action items the owner removed, as `actionItemId`s of their text (never
   * the text), so a re-run of Enhance does not write them back.
   */
  removedActionItemIds?: string[];
  /**
   * Written on this box without AI (`mockEnhance`): a placeholder made of the
   * first note lines and transcript lines, not a recap. It stays in Arctic and
   * is never filed in Library; the next run with AI replaces it.
   */
  local?: true;
}

/**
 * One finished meeting screen recording, served via
 * /api/meetings/[id]/recording?rec=<id>. A call can produce several (one per
 * start/stop segment) — they live on `Meeting.recordings`, keyed by `id`.
 */
export interface MeetingRecording {
  /**
   * Segment id. Maps to the `${botId}-${id}.mp4` the bot-service serves —
   * EXCEPT the legacy sentinel `LEGACY_RECORDING_ID`, which maps to the bare
   * `${botId}.mp4` a pre-multi-recording call wrote (see the recording proxy).
   */
  id: string;
  /** ISO of when this segment started recording. */
  startedAt: string;
  durationSec: number;
  sizeBytes: number;
  /**
   * The bot (and the instance it ran on) that wrote this file. A rejoin gives
   * the meeting a new `botId`/`botOrigin` but keeps its recordings, so the
   * meeting's current pair cannot locate an earlier bot's file. Absent on
   * recordings written before this was stamped; readers fall back to the
   * meeting's pair, which is right for any meeting that never rejoined.
   */
  botId?: string;
  botOrigin?: string | null;
}

/**
 * The id given to a legacy single recording when a pre-multi-recording meeting
 * is decoded into the `recordings[]` shape. Its file on the bot-service is the
 * bare `${botId}.mp4` (no segment suffix), so the recording proxy maps this id
 * back to that name. Deliberately NOT a hex string, so it can never collide
 * with a bot-service-minted `recordingId` (those are hex — see record.ts).
 */
export const LEGACY_RECORDING_ID = "legacy";

/**
 * The whole call's audio (`.flac` on the bot-service, worker/fullAudio.ts),
 * published once when the call ends so the app can re-transcribe the meeting
 * in one pass and replace the live transcript (ARC-165). Deliberately NOT in
 * `recordings[]`: that array is the playable-video list (meeting page, MCP
 * tools, the recap email count), and an audio file is none of those. Keyed by
 * `id` like the video segments; the file stem is the same `${botId}-${id}`,
 * with `.flac` as the container.
 */
export interface MeetingFullAudio {
  /** The capture's recording id; the file is `${botId}-${id}.flac`. */
  id: string;
  /** ISO of when this capture began (bot clock), the file's own start. */
  startedAt: string;
  sizeBytes: number;
  /**
   * How much LATER than the live transcript's timeline the file's first sample
   * is, in ms (the capture's start minus the chunk recorder's, computed
   * bot-side where both clocks live). Re-transcribed times shift by it before
   * speakers are re-attributed. Absent from anything that predates the field.
   */
  captureSkewMs?: number;
  /**
   * The bot (and the instance it ran on) that wrote this file, same rule as
   * MeetingRecording's stamp: a rejoin moves the meeting to a new bot, and the
   * pair on the entry is what still finds an earlier bot's file.
   */
  botId?: string;
  botOrigin?: string | null;
}

/** State of the post-meeting full-recording re-transcribe pass (ARC-165), the
 * same persist-and-publish pattern as Meeting.enhancement. Absent: never ran
 * (nothing to run it on, or the install turned it off). */
export interface RetranscribeState {
  state: "queued" | "running" | "failed" | "done";
  /** Why the pass failed (failed only). The live transcript stays either way. */
  error?: string;
  /** Why the post-swap correction pass (ARC-162, wired at the swap in
   * lib/retranscribe-queue.ts) failed, when it did. `done` states only: the
   * transcript itself stands and the notes ran regardless; only the
   * corrections are missing. */
  correctionsError?: string;
  updatedAt: string;
}

/** Where an imported recording came from. `recording` is audio recorded in the browser, which travels as an upload. */
export type ImportSourceKind = "upload" | "recording" | "drive" | "link";

/**
 * An imported recording's progress, oldest step first. `uploading` waits on the
 * browser's chunks; the job then runs `queued` → `fetching` (Drive or a link
 * only) → `converting` → `transcribing` → `done`, or stops at `failed`.
 */
export type ImportState = "uploading" | "queued" | "fetching" | "converting" | "transcribing" | "done" | "failed";

export const IMPORT_ACTIVE_STATES: readonly ImportState[] = ["uploading", "queued", "fetching", "converting", "transcribing"];

/**
 * A meeting made from an existing recording (lib/import/). The meeting row is
 * the queue, as for the re-transcribe pass: this state lives on the JSON doc,
 * and boot recovery re-enqueues what a restart left in flight. The media
 * itself is never kept: it is converted, transcribed and deleted, and
 * `sourceUrl` is the way back to the original.
 */
export interface MeetingImport {
  kind: ImportSourceKind;
  state: ImportState;
  /** What a person recognises: the file's name or the video's title. */
  name: string;
  /** The original: a Drive file's page or the pasted link. None for an upload. */
  sourceUrl?: string;
  /**
   * One recording, one meeting per person: `drive:<fileId>`, `youtube:<videoId>`,
   * `link:<url>`, `upload:<name>:<size>:<lastModified>`. A partial unique index
   * on (created_by, sourceKey) turns a second import into the first one.
   */
  sourceKey?: string;
  mimeType?: string;
  sizeBytes?: number;
  /** Upload only: bytes the server holds so far. The next chunk starts here. */
  receivedBytes?: number;
  /** Why it failed (failed only), in words for the person who imported it. */
  error?: string;
  /** Automatic retries spent on this run (one per run, for a transient failure). */
  attempts?: number;
  /**
   * A machine-made title given at creation ("Voice recording, ...", "VID_2023..."), to be replaced by a generated
   * one once the transcript exists, as a bot meeting's "Google Meet meeting" is. Only while the title still reads
   * this: a person who renamed the meeting meanwhile keeps their name.
   */
  autoTitleFrom?: string;
  requestedAt: string;
  updatedAt: string;
}

/**
 * Append one recording segment to a meeting's list, deduped by id. The
 * bot-service's callbacks are at-least-once, so a redelivery of the same segment
 * must be a no-op (returns the SAME array reference so callers can skip a write).
 * Order is preserved — segments append in capture order. Pure; the webhook
 * append path calls this.
 */
export function appendRecordingDedup(
  existing: MeetingRecording[],
  rec: MeetingRecording,
): MeetingRecording[] {
  if (existing.some((r) => r.id === rec.id)) return existing;
  return [...existing, rec];
}

/**
 * Normalize a meeting's recording shape on read. New rows carry `recordings[]`;
 * legacy rows carry a single `recording` (pre-multi-recording). Lift the legacy
 * one into a single-element `recordings[]` so every reader sees one shape and
 * old rows still play. Idempotent and cheap; called from the DB decode path.
 */
export function normalizeRecordings(raw: Meeting): Meeting {
  // Legacy rows persisted `recording` (single); the public type no longer
  // exposes it, so read it through a widened view here — the one place that
  // knows about the old shape.
  const m = raw as Meeting & { recording?: MeetingRecording | null };
  const { recording: legacy, ...rest } = m;
  if (Array.isArray(rest.recordings)) return rest; // already new-shape
  if (!legacy) return { ...rest, recordings: [] };
  return {
    ...rest,
    recordings: [
      {
        id: LEGACY_RECORDING_ID,
        // Legacy recordings never stored a start time — anchor to the meeting's.
        startedAt: raw.startedAt,
        durationSec: legacy.durationSec,
        sizeBytes: legacy.sizeBytes,
      },
    ],
  };
}

/**
 * One continuous stretch a participant was visible in the meeting roster. A
 * person who leaves and comes back has multiple intervals; `leftAt` undefined
 * means they were still present at the last observation (their `lastSeenAt`).
 */
export interface PresenceInterval {
  /** ISO — when the bot first saw them present for this stretch. */
  joinedAt: string;
  /** ISO — when the bot first saw them gone. Undefined while still present. */
  leftAt?: string;
}

/** Confidence tier for reconciling a detected roster name with an invitee. */
export type DetectedParticipantMatchConfidence = "high" | "medium" | "none";

/**
 * A participant the bot observed in the meeting UI (Meet's roster panel),
 * reconciled against `Meeting.invitedAttendees`. "High" matches auto-seed
 * `speakerNames`; "medium" and "none" are recorded for the UI to surface
 * (unmatched live attendees, off-invite drop-ins) but never overwrite a
 * transcript label. Populated by the participants webhook — undefined on
 * legacy meetings and any run where the bot never made it in-call.
 */
export interface DetectedParticipant {
  /** Name as it appeared in the meeting UI (Meet roster). */
  name: string;
  /** ISO — first time the bot saw this name across all scrapes. */
  firstSeenAt: string;
  /** ISO — most recent scrape that saw this name present. */
  lastSeenAt: string;
  /**
   * Presence timeline: every continuous stretch this person was in the roster,
   * in order. One interval = joined once and stayed; multiple = they left and
   * came back. A trailing open interval (no `leftAt`) means still present at
   * `lastSeenAt`. Undefined on legacy records (pre-presence-tracking) — treat
   * as a single interval [firstSeenAt, lastSeenAt].
   */
  intervals?: PresenceInterval[];
  /** Matched invitee email when confidence is "high" or "medium". */
  matchedEmail?: string;
  matchedDisplayName?: string;
  matchedUserId?: string;
  matchedImage?: string;
  matchConfidence: DetectedParticipantMatchConfidence;
}
export interface Meeting {
  id: string;
  /** Owning organization (tenant). Set at dispatch from the session. */
  orgId?: string;
  /** User id of whoever dispatched the bot (the owner for private meetings). */
  createdBy?: string;
  /** Who can see this meeting in the org. Defaults to "org" when unset. */
  visibility?: MeetingVisibility;
  /**
   * Where the current `visibility` came from: `"auto"` (the connection's
   * share rule decided it at import), `"manual"` (chosen in the dispatch
   * dialog), `"user"` (changed after the fact from the meeting itself).
   * Provenance only — never an input to who-can-see-what. Lives on the JSON
   * doc (`data`), not a column: nothing queries it, so no migration.
   * Undefined on every row written before this field existed.
   */
  visibilitySource?: "auto" | "manual" | "user";
  /**
   * True when the calendar organizer marked the source event private (Google's
   * own per-event flag). An ingest-time signal that cannot be recovered later,
   * so it is snapshot here: it keeps the meeting private whatever the share
   * rule says, and suppresses the "share this?" nudge. JSON-doc field, no
   * migration. Undefined for manual dispatches and pre-existing rows.
   */
  organizerPrivate?: boolean;
  /**
   * ISO of when the owner dismissed the "share this?" nudge for this meeting,
   * so it is asked once and never again. JSON-doc field, no migration.
   */
  shareNudgeDismissedAt?: string;
  /**
   * ISO of when the owner (or an admin) archived this meeting. Archived
   * meetings leave every sidebar chip for the archive shelf; nothing else changes —
   * access, transcript and notes stay exactly as they were. JSON-doc field, no
   * migration. Undefined = not archived.
   */
  archivedAt?: string;
  /**
   * When the owner last removed part of the AI notes or summary (the beta
   * "remove this part"). A timestamp, never what was removed. Enhance rebuilds
   * both from the transcript, so the meeting screen reads this to warn that a
   * removed line can come back unless it was also removed from the transcript.
   * JSON-doc field, no migration.
   */
  notesRedactedAt?: string;
  /** How the meeting was created. Defaults to "manual" when unset. */
  source?: MeetingSource;
  /** Set on a meeting made from an existing recording (`source: "import"`): where it came from and how far it got. */
  import?: MeetingImport;
  /**
   * For calendar-sourced meetings, a stable per-instance key (`<eventId>:<startISO>`)
   * used to dedupe so the same calendar event is never auto-joined twice.
   */
  calendarEventId?: string;
  title: string;
  platform: Platform;
  /** The meeting link the Codefox bot was sent to join. */
  meetingUrl: string;
  /** Provider bot/worker id, once dispatched (Recall or self-hosted). */
  botId: string | null;
  /**
   * Self-hosted only: the bot-service instance URL that ran this meeting (holds
   * its recording). Set at dispatch; used server-side by the recording proxy to
   * fetch from the right instance in a fleet. An internal URL, not a secret.
   */
  botOrigin?: string | null;
  /**
   * When the current bot was sent (ISO). `startedAt` is the calendar slot, not
   * the dispatch, so nothing else says how long a bot has been knocking — which
   * is what `lib/knock-guard.ts` needs before it lets a re-send withdraw it.
   * Absent on rows dispatched before it existed.
   */
  botDispatchedAt?: string | null;
  /**
   * Screen recordings for this meeting (self-hosted), one per start/stop
   * segment, in the order they were captured. Empty/undefined when the call
   * produced none. Legacy rows persisted a single `recording`; the DB decode
   * lifts that into a one-element array here (see `normalizeRecordings`), so
   * every reader only ever sees this field.
   */
  recordings?: MeetingRecording[];
  /**
   * The whole call's audio captures (ARC-165), one per bot that joined: the
   * raw material for the post-meeting re-transcribe pass that replaces the
   * live transcript. Kept apart from `recordings[]` (the playable-video list);
   * entries are removed once their pass has consumed and deleted the file.
   */
  fullAudio?: MeetingFullAudio[];
  /** ISO timestamp of when the bot was dispatched / call started. */
  startedAt: string;
  /** seconds */
  durationSec: number;
  /**
   * When the notetaker was first let into the call (ISO), set on the first move to in_call or
   * recording. `durationSec` is the calendar slot (the schedule, rejoin rules and calendar read it);
   * this and `callSec` are what really happened.
   */
  inCallAt?: string | null;
  /** How long the notetaker was in the call, in seconds: set when it reports done. */
  callSec?: number | null;
  status: MeetingStatus;
  /** Human-readable reason the bot failed to join/record (set only when failed). */
  failureReason?: string | null;
  /**
   * The same failure as a countable value (set only when failed). Promoted to
   * `meetings.failure_code` so "what were the last 50 failures, by reason" is a
   * query rather than a log trawl. Null on rows that failed before this existed.
   */
  failureCode?: MeetingFailureCode | null;
  /**
   * Zoom's numeric meeting passcode, typed into Arctic after a join failed on
   * it. Reused by every later rejoin of this meeting. As secret as the `pwd`
   * already in `meetingUrl`, and visible to the same people.
   */
  meetingPasscode?: string | null;
  participants: string[];
  /**
   * People invited to this meeting, snapshot from the calendar event at dispatch.
   * Populated by the auto-join sync path and the calendar-popover "Send bot" path.
   * Undefined for legacy meetings and the NewMeetingDialog manual path.
   */
  invitedAttendees?: InvitedAttendee[];
  /**
   * Deliberate per-person shares (distinct from calendar invitees): emails the
   * owner has handed a read of this meeting, whatever its visibility rung. A
   * share is a READER — it keeps access at every level exactly as a participant
   * does, which is why it folds into the same `participantEmails` the ladder
   * consumes. Lowercased on write; undefined/absent means "shared with no one".
   */
  sharedWith?: string[];
  /**
   * Per-meeting record/don't-record override, set from the calendar popover.
   * Undefined = follow the owner's connection rule (`AutoJoinRule`).
   */
  autoJoinOverride?: AutoJoinOverride;
  /**
   * Why the calendar sweep's last dispatch attempt failed, when it was because
   * every notetaker was busy. Read only when the join window closes, so the
   * miss says "every notetaker was busy" instead of the bare window. On the
   * playground, `playground_limit`: the person's one notetaker was elsewhere.
   */
  dispatchError?: "capacity" | "playground_limit";
  /**
   * Whether the bot's recording notice reached the meeting chat (ARC-75), as
   * the bot last reported it. Undefined = no notice configured, or a bot that
   * predates the report. `not_delivered` is what the meeting page warns on.
   */
  recordingNotice?: "posted" | "not_delivered";
  /**
   * Why the call ended, from the bot's "done" (MeetingEndReason). Like
   * `meetDevice`, every terminal status from the bot replaces it, so both
   * describe the meeting's latest bot. Absent on failed meetings, on meetings
   * from before the field, and when the bot could not tell.
   */
  endReason?: MeetingEndReason;
  /** Meet's device answer to the latest bot (MeetDeviceSnapshot). Meet only. */
  meetDevice?: MeetDeviceSnapshot;
  /** What the latest bot's audio chunks came to (TranscriptHealth). Replaced
   * by every terminal status, like `meetDevice`. */
  transcriptHealth?: TranscriptHealth;
  /**
   * Calendar organizer email, snapshot at import. Drives the `organizer_only`
   * rule and the calendar popover's organizer line.
   */
  organizerEmail?: string;
  /** True when the connection owner organizes this event (snapshot at import/update). */
  organizerSelf?: boolean;
  /**
   * The connection owner's own RSVP to this event, refreshed on every sync.
   * Drives the declined-invite skip in `decideAutoJoin` regardless of rule.
   */
  selfResponseStatus?: InvitedAttendee["responseStatus"];
  /** Optional notes a teammate types alongside the meeting (sparse, their words). */
  rawNotes: string;
  /** AI-enhanced markdown notes built from rawNotes + transcript */
  enhancedNotes: string | null;
  summary: MeetingSummary | null;
  /**
   * The note template the AI notes are written in (lib/note-templates.ts),
   * "standard" included. Set by picking one at Enhance; absent, a run takes
   * the newest one its owner used earlier in the same series, and records it.
   */
  templateId?: string;
  /**
   * Background-enhancement job state. Present only while a job is queued or
   * running, or after the last run failed (with a user-facing `error`).
   * Cleared on success — "no state + enhancedNotes set" is the done signal.
   */
  enhancement?: EnhancementState;
  /**
   * The full-recording re-transcribe pass's state (lib/retranscribe-queue.ts),
   * same persist-and-publish pattern as `enhancement`. A failed pass keeps the
   * live transcript and says why here; a done one records that the transcript
   * under this meeting is the full-pass version.
   */
  retranscribe?: RetranscribeState;
  transcript: TranscriptSegment[];
  /**
   * In-call chat messages (#502), hydrated from `meeting_chat_messages` on
   * detail reads exactly as `transcript` is from its child table — never
   * persisted into the JSON doc (see upsertMeeting). Optional (unlike
   * `transcript`) because most rows predate the field and the list path never
   * loads it; readers treat absent as empty.
   */
  chatMessages?: MeetingChatMessage[];
  /**
   * User-friendly names for speakers, keyed by the raw label on the transcript
   * segments. Non-destructive: segments keep their raw labels, so a rename can
   * always be undone.
   */
  speakerNames?: Record<string, string>;
  /**
   * People the bot spotted in the meeting UI (the roster panel, on every
   * platform) while the call was live, reconciled against `invitedAttendees`.
   * Grows across the call as late-joiners arrive. Empty on legacy meetings and
   * any run where the bot never scraped the roster.
   */
  detectedParticipants?: DetectedParticipant[];
}

/**
 * The one platform-support table. `label` names a meeting's platform; `short` is the name in a run of platforms;
 * `experimental` marks a platform the notetaker is not yet verified on across real calls (Google Meet is; Zoom and
 * Teams are not). Every sentence that says which calls Arctic joins reads this through `platformSupportLabel` and
 * `joinablePlatformsText`, so a platform cannot be experimental in one place and not in another.
 */
export const PLATFORM_META: Record<Platform, { label: string; short: string; experimental: boolean }> = {
  google_meet: { label: "Google Meet", short: "Google Meet", experimental: false },
  zoom: { label: "Zoom", short: "Zoom", experimental: true },
  teams: { label: "Microsoft Teams", short: "Teams", experimental: true },
  unknown: { label: "Meeting", short: "Meeting", experimental: false },
};

/** The platforms the notetaker can be sent into, in the order every list names them. */
export const JOINABLE_PLATFORMS = ["google_meet", "zoom", "teams"] as const satisfies readonly Platform[];

/** A platform's name where Arctic says what it supports: "Zoom (experimental)", "Google Meet". */
export function platformSupportLabel(platform: Platform, form: "label" | "short" = "label"): string {
  const meta = PLATFORM_META[platform];
  return meta.experimental ? `${meta[form]} (experimental)` : meta[form];
}

/** Every joinable platform in one phrase: "Google Meet, Zoom (experimental), or Teams (experimental)". */
export function joinablePlatformsText(form: "label" | "short" = "short"): string {
  const names = JOINABLE_PLATFORMS.map((p) => platformSupportLabel(p, form));
  return `${names.slice(0, -1).join(", ")}, or ${names[names.length - 1]}`;
}

/**
 * Visual tone the UI uses to render status. `in-call` and `recording` are both
 * live states but visually distinct — `in-call` is a quiet grey pulse (bot is
 * present but NOT recording video), `recording` is a bold red pulse (bot IS
 * rolling). A meeting participant reading the chat can now see at a glance
 * whether the video is being captured.
 */
export const STATUS_META: Record<
  MeetingStatus,
  {
    label: string;
    tone:
      | "in-call"
      | "recording"
      | "pending"
      | "done"
      | "error"
      | "upcoming"
      | "cancelled";
  }
> = {
  upcoming: { label: "Upcoming", tone: "upcoming" },
  scheduled: { label: "Bot sent", tone: "pending" },
  joining: { label: "Joining…", tone: "pending" },
  waiting_admission: { label: "Waiting to be admitted", tone: "pending" },
  in_call: { label: "In call", tone: "in-call" },
  recording: { label: "Recording", tone: "recording" },
  done: { label: "Done", tone: "done" },
  failed: { label: "Failed", tone: "error" },
  cancelled: { label: "Cancelled", tone: "cancelled" },
  // Reuses the `upcoming` tone — the same calm neutral, for the same reason:
  // the bot isn't (and won't be) in this call. Deliberately NOT `error`; a
  // meeting nobody asked us to record didn't fail at anything.
  not_recorded: { label: "Not recorded", tone: "upcoming" },
};

/**
 * Statuses where a meeting's bot is still expected to be doing work. Single
 * source of truth — `isActive` and the DB reconciliation sweep both read this
 * list, so they can never drift apart.
 */
export const ACTIVE_STATUSES: readonly MeetingStatus[] = [
  "scheduled",
  "joining",
  "waiting_admission",
  "in_call",
  "recording",
];

/** A meeting whose bot is still actively working — UI should keep polling. */
export function isActive(status: MeetingStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

/**
 * Effective visibility, treating legacy/unset meetings as org-visible.
 *
 * The fold is the shared one now. It keeps Arctic's original reading exactly —
 * NULL and anything unrecognised mean `org` — which matters because rows
 * imported before the column existed still carry NULL, and tightening the fold
 * would retroactively hide an org's whole history on deploy day.
 */
export function visibilityOf(m: Pick<Meeting, "visibility">): MeetingVisibility {
  return effectiveVisibility(m.visibility, "org");
}

/**
 * Whether `viewerUserId` may see `m`. Org-scoping is enforced separately (in the
 * DB query); this is the per-user privacy gate.
 *
 * Delegates to the suite's `canView`, which is also what Corsac's documents use
 * — one predicate, so "who can see a private thing" cannot mean two different
 * things in two products. The rules it applies, unchanged from Arctic's own:
 *
 *  - `org` — anyone in the org.
 *  - `admins` — the owner, the org's admins, and anyone on the invite.
 *  - `private` — the owner and anyone on the invite, **no admin override**.
 *
 * A private meeting belongs to its PARTICIPANTS, not just the calendar owner who
 * imported it, so an org member on the invite list may view it (matched
 * case-insensitively). No viewer email — an internal caller — fails closed.
 *
 * `viewerRole` defaults to `"member"`, which is the fail-closed reading: a call
 * site that has not been told the viewer's role can never widen access by
 * omission, it can only be as strict as Arctic was before the middle rung
 * existed.
 */
export function canViewMeeting(
  m: Pick<Meeting, "visibility" | "createdBy" | "invitedAttendees" | "sharedWith">,
  viewerUserId: string | undefined,
  viewerEmail?: string,
  viewerRole: Role = "member"
): boolean {
  return sharedCanView(
    {
      visibility: m.visibility,
      ownerId: m.createdBy,
      // Invitees and explicit shares are both counterparties who keep access at
      // every rung — one combined participant list, so the ladder treats a
      // shared colleague exactly as it treats someone on the invite.
      participantEmails: [
        ...(m.invitedAttendees ?? []).map((a) => a.email),
        ...(m.sharedWith ?? []),
      ],
    },
    { id: viewerUserId, role: viewerRole, email: viewerEmail },
    "org"
  );
}
