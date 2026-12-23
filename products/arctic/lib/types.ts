import {
  canView as sharedCanView,
  effectiveVisibility,
  type Role,
  type Visibility,
} from "@codefox/shared/access";

export type Platform = "google_meet" | "zoom" | "teams" | "unknown";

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
 * Why a meeting `failed`. The bot-service's codes are spelled out again
 * (`bot-service/src/worker/failureCode.ts`), because the app imports nothing from that service: keep the two
 * in step. `unknown` is a failure the code cannot name yet.
 */
export type MeetingFailureCode =
  // Raised by the bot-service worker (see its failureCode.ts).
  | "auth_expired"
  | "join_blocked"
  | "admission_denied"
  | "admission_timeout"
  | "bad_link"
  | "prejoin_timeout"
  | "platform_error"
  | "capture_failed"
  | "unknown"
  // Raised by the app: no bot was dispatched inside the grace window (lib/sync.ts, db.ts
  // reapStaleDispatchClaims).
  | "missed_join_window"
  // Raised by the app: still active past the hard cap with nothing captured since (db.ts
  // markStuckMeetingsFailed).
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
 * As the bot saw it. Must match `EndReason` in `bot-service/src/types.ts`.
 * alone: everyone else left.
 * no_one_joined: nobody else came within the grace.
 * call_ended: the host ended the call or removed the bot, which the platform's end screen does not tell apart.
 * page_lost: the meeting page closed or crashed.
 * stopped: Stop in the app, `@arctic leave`, or the length cap.
 */
export type MeetingEndReason = "alone" | "no_one_joined" | "call_ended" | "page_lost" | "stopped";

const MEETING_END_REASONS: readonly MeetingEndReason[] = [
  "alone",
  "no_one_joined",
  "call_ended",
  "page_lost",
  "stopped",
];

/** Undefined when it is not one of ours. */
export function normalizeEndReason(value: unknown): MeetingEndReason | undefined {
  return typeof value === "string" && (MEETING_END_REASONS as readonly string[]).includes(value)
    ? (value as MeetingEndReason)
    : undefined;
}

/**
 * How many audio chunks came to each outcome. `lost`: speech to text failed for good. `silence`: digital
 * silence. `noSpeech`: audio with no words. `speech`: became transcript.
 */
export interface TranscriptHealth {
  speech: number;
  noSpeech: number;
  silence: number;
  lost: number;
}

/** Undefined unless all four are whole, non-negative counts. */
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
 * Meet's answer to the bot's device registration. `flag` is its field 36, which others read as Google's "this
 * is automated" flag (0 for an ordinary browser): a guess, so telemetry and never a decision. Null when the
 * bot could not read the body.
 */
export interface MeetDeviceSnapshot {
  httpStatus: number;
  flag: number | null;
}

/**
 * Undefined when it is not valid. The status is a whole number from 100 to 599; the flag null or a whole
 * number of at most 32 bits.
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
 * Read from the bot's own cgroup and sent once at teardown. MB are MiB; a null peak is a reading that never
 * succeeded.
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

/** A day-long call on a 1,024-core box with 1 TiB of RAM. */
const USAGE_MAX_SEC = 86_400;
const USAGE_MAX_CORES = 1_024;
const USAGE_MAX_MB = 1_048_576;
const USAGE_MAX_SAMPLES = 1_000_000;

/**
 * Null when any field is missing or out of bounds: a half-read report would put a zero where nothing was
 * measured.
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
 * The suite's ladder (`@codefox/shared/access`). `private` has no admin override; see `canViewMeeting` for who
 * may read each rung.
 */
export type MeetingVisibility = Visibility;

/**
 * Sent by hand, from the calendar, an imported recording, or a meeting tab transcribed in the person's own
 * browser.
 */
type MeetingSource = "manual" | "calendar" | "import" | "tab";

/**
 * Which calendar meetings the bot joins by itself (`decideAutoJoin`). `"none"` still imports them, so one can
 * be opted in.
 */
export type AutoJoinRule =
  | "all"
  | "organizer_only"
  | "none";

export type AutoJoinOverride = "join" | "skip";

/** In picker order. */
export const AUTO_JOIN_RULES: readonly AutoJoinRule[] = [
  "all",
  "organizer_only",
  "none",
];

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
 * Which calendar meetings are shared with the org, decided only when they are imported (`decideAutoShare`), so
 * it can never expose what is already recorded. `null` (never answered) reads as `"none"`.
 */
export type AutoShareRule = "internal" | "all" | "none";

/** In picker order. */
export const AUTO_SHARE_RULES: readonly AutoShareRule[] = [
  "internal",
  "all",
  "none",
];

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

/** One connection per user: connecting a second provider replaces the first. */
export type OAuthCalendarProvider = "google" | "microsoft";
/** `ics` has no OAuth client and no consent screen, so it is not in `CALENDAR_PROVIDERS`. */
export type CalendarProvider = OAuthCalendarProvider | "ics";

/** In picker order. */
export const CALENDAR_PROVIDERS: readonly OAuthCalendarProvider[] = ["google", "microsoft"];

/**
 * Markers in `grantedScopes` for a row the app made itself and reads with the tenant's permission, not a
 * person's token. `ORG_CALENDAR_OPTED_OUT` is kept only so the sweep does not provision the person again;
 * every reader treats it as no connection.
 */
export const ORG_CALENDAR_SCOPE = "org:Calendars.Read";
export const ORG_CALENDAR_OPTED_OUT = "org:opted-out";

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

/** As it was at dispatch. Undefined, not empty, on old meetings and ones sent by hand. */
export interface InvitedAttendee {
  email: string;
  displayName?: string;
  responseStatus: "needsAction" | "declined" | "tentative" | "accepted";
  /** By email domain. */
  isOrgMember: boolean;
  /** users.id when the email matches a users row. */
  userId?: string;
  image?: string;
}

export type TranscriptSource = "meet_captions" | "stt_mixed" | "stt_speaker" | "stt_tab";

const TRANSCRIPT_SOURCES: readonly TranscriptSource[] = ["meet_captions", "stt_mixed", "stt_speaker", "stt_tab"];

export function normalizeTranscriptSource(value: unknown): TranscriptSource | undefined {
  return (TRANSCRIPT_SOURCES as readonly unknown[]).includes(value) ? (value as TranscriptSource) : undefined;
}

export interface TranscriptSegment {
  id: string;
  /** seconds from start of recording */
  t: number;
  /** Stable within this meeting. Never made up from the speaker's name. */
  speakerId?: string;
  /** Human-readable display label retained alongside the opaque identity. */
  speaker: string;
  text: string;
  /**
   * `meet_captions`: Google Meet's live captions. `stt_mixed`: speech to text on the call's audio.
   * `stt_speaker`: on one person's own audio. `stt_tab`: on the sound of a meeting tab. Absent on old rows, all
   * of which were Arctic's speech to text.
   */
  source?: TranscriptSource;
  /**
   * Seconds from the start of the recording, when the bot measured it. Absent: readers estimate one chunk
   * (lib/transcript-turns.ts). Two spans that overlap are people talking over each other.
   */
  tEnd?: number;
}

/**
 * `t` is seconds from the meeting's start, `at` the bot's clock. Commands and the bot's own posts are never
 * stored.
 */
export interface MeetingChatMessage {
  id: string;
  /** Seconds from the start of the meeting, derived from `at` at insert. */
  t: number;
  /** ISO, the bot's clock. */
  at?: string;
  /** When the bot could tell who wrote it. */
  sender?: string;
  text: string;
}

/**
 * From an untrusted webhook, and it becomes a lasting key: room for Meet resource names and namespaced CSRCs,
 * no control characters, bounded length.
 */
/**
 * From an untrusted webhook: finite, not before the start and at most an hour after it. Anything else is
 * dropped.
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
  /**
   * `ai_` plus a hash of the text (lib/action-items.ts), so Enhance gives the same item the same id. Older
   * summaries hold positional ids (`ai_0`).
   */
  id: string;
  text: string;
  owner?: string;
  /** Only when it is one of the meeting's invitees. */
  ownerEmail?: string;
  /** `YYYY-MM-DD`, only when the meeting named a day. */
  due?: string;
  /** `before` a deadline, `on` a day. Set only with `due`. */
  dueKind?: "on" | "before";
  done: boolean;
}

export interface AskTurn {
  role: "user" | "assistant";
  content: string;
}

export interface EnhancementState {
  state: "queued" | "running" | "failed";
  /** For the user, already in plain words. Failed only. */
  error?: string;
  /** Where to change it, when Admin refused Arctic. */
  adminUsageUrl?: string;
  /**
   * "notes": the job rewrites the notes only and keeps the summary. Absent: both. Stored so a retry or a restart
   * runs the same job.
   */
  scope?: "notes";
  updatedAt: string;
}

export interface MeetingSummary {
  tldr: string;
  decisions: string[];
  actionItems: ActionItem[];
  topics: string[];
  /** Ids only, never the text, so Enhance does not write them back. */
  removedActionItemIds?: string[];
  /** Written here without AI: a placeholder, never filed in Library. The next run with AI replaces it. */
  local?: true;
}

/** One per start and stop. */
export interface MeetingRecording {
  /** The file is `${botId}-${id}.mp4`, except for `LEGACY_RECORDING_ID`, which is the bare `${botId}.mp4`. */
  id: string;
  /** ISO. */
  startedAt: string;
  durationSec: number;
  sizeBytes: number;
  /**
   * The bot and instance that wrote this file: a rejoin gives the meeting a new pair, which cannot find an
   * earlier bot's file. Absent on old recordings: readers use the meeting's pair.
   */
  botId?: string;
  botOrigin?: string | null;
}

/**
 * For an old single recording, whose file is the bare `${botId}.mp4`. Not a hex string on purpose, so it can
 * never collide with a real id.
 */
export const LEGACY_RECORDING_ID = "legacy";

/**
 * The whole call's audio, published once at the end for the re-transcribe pass. Not in `recordings[]`, which
 * is the list of playable videos. The file is `${botId}-${id}.flac`.
 */
export interface MeetingFullAudio {
  id: string;
  /** ISO, the bot's clock: the file's own start. */
  startedAt: string;
  sizeBytes: number;
  /**
   * How much later than the live transcript the file starts, in ms. New times are shifted by it before speakers
   * are matched. Absent on older captures.
   */
  captureSkewMs?: number;
  /** As MeetingRecording's: still finds an earlier bot's file after a rejoin. */
  botId?: string;
  botOrigin?: string | null;
}

/** Absent: never ran. */
export interface RetranscribeState {
  state: "queued" | "running" | "failed" | "done";
  /** The owner asked for Arabic. Absent: the automatic pass. */
  language?: "ar";
  /** Failed only. The live transcript stays either way. */
  error?: string;
  /** Why the correction pass failed. `done` only: the transcript stands and the notes ran. */
  correctionsError?: string;
  updatedAt: string;
}

/** `recording` is audio recorded in the browser. `drive` and `link` are only on older imports. */
export type ImportSourceKind = "upload" | "recording" | "drive" | "link";

/**
 * In order: `uploading` waits on the browser's chunks, then `queued`, `converting`, `transcribing`, and `done`
 * or `failed`.
 */
export type ImportState = "uploading" | "queued" | "converting" | "transcribing" | "done" | "failed";

export const IMPORT_ACTIVE_STATES: readonly ImportState[] = ["uploading", "queued", "converting", "transcribing"];

/** The media itself is never kept: it is converted, transcribed and deleted. */
export interface MeetingImport {
  kind: ImportSourceKind;
  state: ImportState;
  /** Arabic, when the importer chose it. Absent: detected. */
  language?: "ar";
  /** The file's name or the video's title. */
  name: string;
  /** Of an older Drive or link import; none for an upload. */
  sourceUrl?: string;
  /**
   * `upload:<name>:<size>:<lastModified>`. A unique index on (created_by, sourceKey) turns a second import into
   * the first one.
   */
  sourceKey?: string;
  mimeType?: string;
  sizeBytes?: number;
  /** Upload only: what the server holds so far, where the next chunk starts. */
  receivedBytes?: number;
  error?: string;
  /** One automatic retry per run, for a transient failure. */
  attempts?: number;
  /**
   * A machine-made title, replaced by a generated one once there is a transcript, but only while the title still
   * reads this: a person's rename is kept.
   */
  autoTitleFrom?: string;
  requestedAt: string;
  updatedAt: string;
}

/** A redelivery returns the same array reference, so callers can skip the write. Order is kept. */
export function appendRecordingDedup(
  existing: MeetingRecording[],
  rec: MeetingRecording,
): MeetingRecording[] {
  if (existing.some((r) => r.id === rec.id)) return existing;
  return [...existing, rec];
}

/** Old rows have a single `recording`: lifted into `recordings[]` so every reader sees one shape. Idempotent. */
export function normalizeRecordings(raw: Meeting): Meeting {
  // The one place that knows the old shape.
  const m = raw as Meeting & { recording?: MeetingRecording | null };
  const { recording: legacy, ...rest } = m;
  if (Array.isArray(rest.recordings)) return rest;
  if (!legacy) return { ...rest, recordings: [] };
  return {
    ...rest,
    recordings: [
      {
        id: LEGACY_RECORDING_ID,
        startedAt: raw.startedAt,
        durationSec: legacy.durationSec,
        sizeBytes: legacy.sizeBytes,
      },
    ],
  };
}

/** `leftAt` undefined: still present at the last observation. */
export interface PresenceInterval {
  /** ISO. */
  joinedAt: string;
  /** ISO. Undefined while still present. */
  leftAt?: string;
}

type DetectedParticipantMatchConfidence = "high" | "medium" | "none";

/**
 * A name off the meeting's roster, matched with the invitees. Only "high" matches name a speaker; the others
 * are shown but never change a transcript label. Undefined when the bot never got into the call.
 */
export interface DetectedParticipant {
  name: string;
  /** ISO. */
  firstSeenAt: string;
  /** ISO, the latest time the name was present. */
  lastSeenAt: string;
  /**
   * In order. No `leftAt` on the last one: still present at `lastSeenAt`. Undefined on old records: read as one
   * stretch from firstSeenAt to lastSeenAt.
   */
  intervals?: PresenceInterval[];
  /** Only when confidence is "high" or "medium". */
  matchedEmail?: string;
  matchedDisplayName?: string;
  matchedUserId?: string;
  matchConfidence: DetectedParticipantMatchConfidence;
}
export interface Meeting {
  id: string;
  /** The tenant, set at dispatch from the session. */
  orgId?: string;
  /** The owner. */
  createdBy?: string;
  /** "org" when unset. */
  visibility?: MeetingVisibility;
  /**
   * `"auto"`: the share rule at import. `"manual"`: chosen at dispatch. `"user"`: changed later. Never used to
   * decide who may see it. Undefined on old rows.
   */
  visibilitySource?: "auto" | "manual" | "user";
  /**
   * The organizer marked the event private. Kept here because it cannot be read again later: it keeps the
   * meeting private whatever the share rule says.
   */
  organizerPrivate?: boolean;
  /**
   * A hash of the event's link, length and guests at the last sync. The sync compares the calendar with this, so
   * a guest list corrected by hand is not put back. Undefined on old rows.
   */
  inviteKey?: string;
  /** ISO; undefined: not archived. Access, transcript and notes stay as they were. */
  archivedAt?: string;
  /**
   * When, never what was removed. The screen warns that Enhance can bring a removed line back unless it was
   * removed from the transcript too.
   */
  notesRedactedAt?: string;
  source?: MeetingSource;
  /** Only with `source: "import"`. */
  import?: MeetingImport;
  /**
   * Only with `source: "tab"`. `lastSeenAt` is the page's heartbeat, written on its own so it never races an
   * edit.
   */
  tabCapture?: { lastSeenAt: string; endedBy?: "person" | "lost" };
  /** `<eventId>:<startISO>`, so the same event is never joined twice. */
  calendarEventId?: string;
  title: string;
  platform: Platform;
  meetingUrl: string;
  /** Null until dispatched. */
  botId: string | null;
  /** The bot-service instance that ran this meeting and holds its recording. An internal URL, not a secret. */
  botOrigin?: string | null;
  /**
   * ISO. `startedAt` is the calendar slot, so only this says how long a bot has been knocking
   * (lib/knock-guard.ts). Absent on old rows.
   */
  botDispatchedAt?: string | null;
  /** In the order captured. */
  recordings?: MeetingRecording[];
  /** One per bot that joined. An entry leaves once its pass has used and deleted the file. */
  fullAudio?: MeetingFullAudio[];
  /** ISO: when the bot was dispatched or the call started. */
  startedAt: string;
  /** seconds */
  durationSec: number;
  /**
   * ISO, the first move into the call. `durationSec` is the calendar slot; this and `callSec` are what really
   * happened.
   */
  inCallAt?: string | null;
  /** Seconds the notetaker was in the call, set when it reports done. */
  callSec?: number | null;
  status: MeetingStatus;
  /** For people; set only when failed. */
  failureReason?: string | null;
  /** Set only when failed, and copied to `meetings.failure_code`. Null on older failures. */
  failureCode?: MeetingFailureCode | null;
  /**
   * Typed in after a join failed on it, and used by every later rejoin. As secret as the `pwd` in `meetingUrl`,
   * and visible to the same people.
   */
  meetingPasscode?: string | null;
  participants: string[];
  /** As the calendar had them at dispatch. Undefined on old meetings and ones sent by hand. */
  invitedAttendees?: InvitedAttendee[];
  /** Emails the owner has given a read to, kept at every visibility level. Lowercased on write. */
  sharedWith?: string[];
  /** Undefined: follow the owner's rule. */
  autoJoinOverride?: AutoJoinOverride;
  /**
   * Why the last dispatch failed when every notetaker was busy, so a miss can say so. `playground_limit`: the
   * person's one notetaker was elsewhere.
   */
  dispatchError?: "capacity" | "playground_limit";
  /** Undefined: no notice configured, or an older bot. `not_delivered` is what the meeting page warns on. */
  recordingNotice?: "posted" | "not_delivered";
  /**
   * Replaced by every terminal status, so it describes the latest bot. Absent on failed meetings and when the
   * bot could not tell.
   */
  endReason?: MeetingEndReason;
  /** From the latest bot. Meet only. */
  meetDevice?: MeetDeviceSnapshot;
  /** From the latest bot, replaced by every terminal status. */
  transcriptHealth?: TranscriptHealth;
  /** As it was at import. */
  organizerEmail?: string;
  /** The connection owner organizes this event. */
  organizerSelf?: boolean;
  /** The connection owner's own answer, refreshed on every sync. */
  selfResponseStatus?: InvitedAttendee["responseStatus"];
  /** In the person's own words. */
  rawNotes: string;
  /** Markdown. */
  enhancedNotes: string | null;
  summary: MeetingSummary | null;
  /** "standard" included. Absent: a run takes the newest one its owner used in the series, and records it. */
  templateId?: string;
  /** Present only while a job is queued or running, or after the last run failed. Cleared on success. */
  enhancement?: EnhancementState;
  /**
   * A failed pass keeps the live transcript and says why; a done one means this transcript is the full-pass
   * version.
   */
  retranscribe?: RetranscribeState;
  transcript: TranscriptSegment[];
  /** Loaded on detail reads only, never stored in the JSON doc. Absent reads as empty. */
  chatMessages?: MeetingChatMessage[];
  /** Keyed by the raw label. Segments keep their labels, so a rename can always be undone. */
  speakerNames?: Record<string, string>;
  /** Grows as people join. Empty when the bot never read the roster. */
  detectedParticipants?: DetectedParticipant[];
}

/**
 * `experimental`: the notetaker is not yet proven there. Every sentence about which calls Arctic joins must
 * read this through `platformSupportLabel` or `joinablePlatformsText`.
 */
export const PLATFORM_META: Record<Platform, { label: string; short: string; experimental: boolean }> = {
  google_meet: { label: "Google Meet", short: "Google Meet", experimental: false },
  zoom: { label: "Zoom", short: "Zoom", experimental: true },
  teams: { label: "Microsoft Teams", short: "Teams", experimental: true },
  unknown: { label: "Meeting", short: "Meeting", experimental: false },
};

/** In the order every list names them. */
const JOINABLE_PLATFORMS = ["google_meet", "zoom", "teams"] as const satisfies readonly Platform[];

/** "Zoom (experimental)", "Google Meet". */
export function platformSupportLabel(platform: Platform, form: "label" | "short" = "label"): string {
  const meta = PLATFORM_META[platform];
  return meta.experimental ? `${meta[form]} (experimental)` : meta[form];
}

/** "Google Meet, Zoom (experimental), or Teams (experimental)". */
export function joinablePlatformsText(form: "label" | "short" = "short"): string {
  const names = JOINABLE_PLATFORMS.map((p) => platformSupportLabel(p, form));
  return `${names.slice(0, -1).join(", ")}, or ${names[names.length - 1]}`;
}

/**
 * `in-call` (present, not recording video) and `recording` must look different: people in the call need to see
 * whether video is being captured.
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
  // Not `error`: a meeting nobody asked us to record did not fail.
  not_recorded: { label: "Not recorded", tone: "upcoming" },
};

/** `isActive` and the reconciliation sweep both read this list. */
export const ACTIVE_STATUSES: readonly MeetingStatus[] = [
  "scheduled",
  "joining",
  "waiting_admission",
  "in_call",
  "recording",
];

export function isActive(status: MeetingStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

/** Null and anything unknown read as `org`: tightening this would hide an org's whole history. */
export function visibilityOf(m: Pick<Meeting, "visibility">): MeetingVisibility {
  return effectiveVisibility(m.visibility, "org");
}

/**
 * Org scoping is done separately, in the query. `org`: anyone in the org. `admins`: the owner, admins,
 * invitees and people it was shared with. `private`: the owner and the addresses in `sharedWith`, never admins
 * or invitees: being invited to the call is not a grant to read what was said in it. `visibleTo` in
 * `lib/db.ts` is the same rule for Postgres. No viewer email fails closed, and `viewerRole` defaults to
 * `"member"`, so leaving it out can never widen access.
 */
export function canViewMeeting(
  m: Pick<Meeting, "visibility" | "createdBy" | "invitedAttendees" | "sharedWith">,
  viewerUserId: string | undefined,
  viewerEmail?: string,
  viewerRole: Role = "member"
): boolean {
  const invitees = (m.invitedAttendees ?? []).map((a) => a.email);
  const shared = m.sharedWith ?? [];
  return sharedCanView(
    {
      visibility: m.visibility,
      ownerId: m.createdBy,
      // Above `private`, invitees and shares both keep access. At `private` only the owner's own shares count.
      participantEmails: visibilityOf(m) === "private" ? shared : [...invitees, ...shared],
    },
    { id: viewerUserId, role: viewerRole, email: viewerEmail },
    "org"
  );
}
