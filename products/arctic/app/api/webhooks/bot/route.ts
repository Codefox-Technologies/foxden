import { NextResponse, after } from "next/server";
import { verifyBotCallback } from "@/lib/bot";
import {
  appendFullAudio,
  appendRecording,
  appendTranscript,
  applyStatus,
  autoTitleByBotId,
  handleChatCommand,
  handleParticipantsDetected,
  newChatMessageId,
  newSegmentId,
} from "@/lib/webhook-handlers";
import { publish } from "@/lib/live";
import {
  appendChatMessage,
  claimFinishByBotId,
  getMeetingByBotId,
  getMeetingRefByBotId,
  insertBotUsage,
  patchMeetingByBotId,
} from "@/lib/db";
import { enqueueRetranscribe } from "@/lib/retranscribe-queue";
import { announceMeetingEnded } from "@/lib/suite-events";
import {
  normalizeBotUsage,
  normalizeEndReason,
  normalizeMeetDevice,
  normalizeSegmentEnd,
  normalizeSpeakerId,
  normalizeTranscriptSource,
  normalizeTranscriptHealth,
  MEETING_FAILURE_CODES,
  type MeetingFailureCode,
  type MeetingStatus,
  type TranscriptSegment,
} from "@/lib/types";

export const dynamic = "force-dynamic";

/** Best effort: a failed lookup must never fail the webhook, since the client's poll covers a miss. */
async function publishMeetingChange(botId: string): Promise<void> {
  try {
    const ref = await getMeetingRefByBotId(botId);
    if (ref) publish(ref.orgId, { topic: "meeting", id: ref.id });
  } catch {
    /* poll fallback covers it */
  }
}

/**
 * Separate from `publishMeetingChange`: a `meeting` signal makes every client refetch the row and the list,
 * which is ruinous once per utterance. This one says "there is more" and each client reads on from its own
 * cursor.
 */
async function publishTranscriptChange(botId: string): Promise<void> {
  try {
    const ref = await getMeetingRefByBotId(botId);
    if (ref) publish(ref.orgId, { topic: "transcript", id: ref.id });
  } catch {
    /* poll fallback covers it */
  }
}

/**
 * Callbacks from the bot-service, signed with BOT_SERVICE_SECRET in `x-bot-signature`. `chat_command` is the
 * one event answered with text to post back.
 * Every other event comes through the bot's outbox: in order, retried until answered, so each branch must be
 * safe to apply twice. 2xx is done, any 4xx but 408/429 is dropped for good, a 5xx is retried up to eight
 * times.
 */
export async function POST(req: Request) {
  const rawBody = await req.text();
  if (!(await verifyBotCallback(rawBody, req.headers))) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let evt: BotEvent;
  try {
    evt = JSON.parse(rawBody) as BotEvent;
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (!evt.botId) return NextResponse.json({ ok: true, ignored: "no bot id" });

  if (evt.type === "transcript" && evt.segment) {
    const speakerId = normalizeSpeakerId(evt.segment.speakerId);
    const t = typeof evt.segment.t === "number" ? evt.segment.t : 0;
    const tEnd = normalizeSegmentEnd(t, evt.segment.tEnd);
    const source = normalizeTranscriptSource(evt.segment.source);
    const seg: TranscriptSegment = {
      id: evt.segment.id || newSegmentId(),
      t,
      ...(tEnd !== undefined ? { tEnd } : {}),
      ...(speakerId ? { speakerId } : {}),
      ...(source ? { source } : {}),
      speaker: evt.segment.speaker?.trim() || "Speaker",
      text: evt.segment.text?.trim() || "",
    };
    if (seg.text) {
      const promoted = await appendTranscript(evt.botId, seg);
      await publishTranscriptChange(evt.botId);
      // The first segment also moves the meeting to "in_call", a row change, so it needs the `meeting` signal too.
      if (promoted) await publishMeetingChange(evt.botId);
    }
    return NextResponse.json({ ok: true });
  }

  if (evt.type === "chat" && evt.message) {
    const text = evt.message.text?.trim() || "";
    if (text) {
      // A sender is a display name that becomes durable data: bounded, no control characters, else dropped.
      const sender = normalizeSpeakerId(evt.message.sender);
      // An oversized or missing id gets a fresh one: the message lands, and only its dedup is lost.
      const rawId = typeof evt.message.id === "string" ? evt.message.id.trim() : "";
      await appendChatMessage(evt.botId, {
        id: rawId && rawId.length <= 256 ? rawId : newChatMessageId(),
        ...(typeof evt.message.at === "string" && evt.message.at ? { at: evt.message.at } : {}),
        ...(sender ? { sender } : {}),
        text,
      });
      await publishMeetingChange(evt.botId);
    }
    return NextResponse.json({ ok: true });
  }

  if (evt.type === "status" && evt.status && VALID_STATUS.has(evt.status)) {
    // Checked against the app's union: an unknown value would land in the table as a category nothing can read.
    const code =
      typeof evt.code === "string" && (MEETING_FAILURE_CODES as readonly string[]).includes(evt.code)
        ? (evt.code as MeetingFailureCode)
        : undefined;
    // An unknown value is dropped, and is never a reason to refuse the status it came with.
    await applyStatus(evt.botId, evt.status, evt.reason, code, {
      endReason: normalizeEndReason(evt.endReason),
      meetDevice: normalizeMeetDevice(evt.meetDevice),
      transcriptHealth: normalizeTranscriptHealth(evt.transcriptHealth),
    });
    await publishMeetingChange(evt.botId);
    // Publish again after the title is made, or a client that refetched on "done" shows the old one until the next
    // poll.
    // Once per bot, not per "done": the bot retries an unanswered callback, and the old bot's "done" after a
    // rejoin finds no meeting. Not keyed on the status moving: Stop settles the row before the bot reports, and
    // that report must still produce the notes.
    if (evt.status === "done" && (await claimFinishByBotId(evt.botId)))
      after(async () => {
        // A title failure must not cost the meeting its notes.
        await autoTitleByBotId(evt.botId).catch((err) =>
          console.warn(`[bot] title failed for bot=${evt.botId}: ${err instanceof Error ? err.message : String(err)}`),
        );
        await publishMeetingChange(evt.botId);
        // The re-transcribe pass runs first when there is a full recording, so the notes are written from the final
        // transcript.
        const finished = await getMeetingByBotId(evt.botId);
        // The meeting-ended event waits for the notes; with none coming it is announced here.
        if (finished && !(await enqueueRetranscribe(finished.id))) await announceMeetingEnded(finished.id);
      });
    return NextResponse.json({ ok: true });
  }

  if (evt.type === "chat_command" && evt.command) {
    // Before handling: `rejoin` changes the row's bot_id, so a lookup by evt.botId afterwards finds nothing.
    const ref = await getMeetingRefByBotId(evt.botId);
    const { reply, action } = await handleChatCommand(evt.botId, evt.command, evt.arg || "");
    if (ref) publish(ref.orgId, { topic: "meeting", id: ref.id });
    return NextResponse.json({ ok: true, reply, ...(action ? { action } : {}) });
  }

  if (
    evt.type === "recording" &&
    evt.recording &&
    typeof evt.recording.sizeBytes === "number" &&
    typeof evt.recording.recordingId === "string" &&
    evt.recording.recordingId
  ) {
    // The whole call's audio is the re-transcribe pass's raw material, never a playable video.
    if (evt.recording.kind === "fullAudio") {
      await appendFullAudio(evt.botId, {
        id: evt.recording.recordingId,
        startedAt:
          typeof evt.recording.startedAt === "string" && evt.recording.startedAt
            ? evt.recording.startedAt
            : new Date().toISOString(),
        sizeBytes: Math.max(0, Math.round(evt.recording.sizeBytes)),
        ...(typeof evt.recording.captureSkewMs === "number" && evt.recording.captureSkewMs >= 0
          ? { captureSkewMs: Math.round(evt.recording.captureSkewMs) }
          : {}),
      });
      await publishMeetingChange(evt.botId);
      return NextResponse.json({ ok: true });
    }
    await appendRecording(evt.botId, {
      id: evt.recording.recordingId,
      startedAt:
        typeof evt.recording.startedAt === "string" && evt.recording.startedAt
          ? evt.recording.startedAt
          : new Date().toISOString(),
      durationSec: Math.max(0, Math.round(evt.recording.durationSec ?? 0)),
      sizeBytes: Math.max(0, Math.round(evt.recording.sizeBytes)),
    });
    await publishMeetingChange(evt.botId);
    return NextResponse.json({ ok: true });
  }

  // `names` is an older bot's name for `present`.
  const roster = Array.isArray(evt.present) ? evt.present : evt.names;
  if (evt.type === "participants" && Array.isArray(roster)) {
    const capturedAt =
      typeof evt.capturedAt === "string" && evt.capturedAt
        ? evt.capturedAt
        : new Date().toISOString();
    const present = roster
      .filter((n): n is string => typeof n === "string")
      .map((n) => n.trim())
      .filter((n) => n.length > 0);
    if (present.length > 0) {
      await handleParticipantsDetected(evt.botId, present, capturedAt);
      await publishMeetingChange(evt.botId);
    }
    return NextResponse.json({ ok: true });
  }

  if (evt.type === "usage") {
    // A malformed report is refused rather than stored in part; the 400 tells the bot's outbox to drop it, not
    // retry.
    const usage = normalizeBotUsage(evt.usage);
    if (!usage) return NextResponse.json({ error: "Invalid usage report" }, { status: 400 });
    // Keyed by the bot, so a redelivered report is a no-op.
    await insertBotUsage(evt.botId, usage);
    return NextResponse.json({ ok: true });
  }

  if (evt.type === "notice" && typeof evt.delivered === "boolean") {
    const recordingNotice = evt.delivered ? "posted" : "not_delivered";
    await patchMeetingByBotId(evt.botId, (m) => ({ ...m, recordingNotice }));
    await publishMeetingChange(evt.botId);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ ok: true, ignored: evt.type });
}

const VALID_STATUS = new Set<MeetingStatus>([
  "scheduled",
  "joining",
  "waiting_admission",
  "in_call",
  "recording",
  "done",
  "failed",
]);

interface BotEvent {
  type: "status" | "transcript" | "recording" | "chat" | "chat_command" | "participants" | "notice" | "usage";
  delivered?: unknown;
  botId: string;
  status?: MeetingStatus;
  reason?: string;
  /** Checked against MEETING_FAILURE_CODES; an older bot sends none and the meeting records "unknown". */
  code?: string;
  endReason?: unknown;
  meetDevice?: unknown;
  transcriptHealth?: unknown;
  usage?: unknown;
  segment?: { id?: string; t?: number; tEnd?: unknown; speakerId?: unknown; source?: unknown; speaker?: string; text?: string };
  /** `chat`: `at` is the bot's read-time ISO; `sender` is absent when the bot could not tell who wrote it. */
  message?: { id?: string; sender?: unknown; text?: string; at?: string };
  recording?: {
    recordingId?: string;
    startedAt?: string;
    durationSec?: number;
    sizeBytes?: number;
    /** "fullAudio" is the whole call's FLAC; absent is a video segment. */
    kind?: string;
    /** fullAudio only: ms later than the live transcript's timeline the file starts. */
    captureSkewMs?: number;
  };
  command?: string;
  arg?: string;
  /**
   * `participants`: everybody visible at `capturedAt`, sent on every join or leave and once at the end. `names`
   * is an older bot's name for it.
   */
  present?: string[];
  names?: string[];
  /** ISO of when the scrape ran (bot clock). */
  capturedAt?: string;
}
