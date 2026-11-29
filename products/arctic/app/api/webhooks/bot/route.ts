import { NextResponse, after } from "next/server";
import { onMeetingFinished, onTranscriptPersisted } from "@/features/server";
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

/**
 * Nudge every client in the meeting's org to refetch it. Resolves botId →
 * { id, orgId } with a cheap promoted-column lookup (no JSON/segment load).
 * Best-effort: a realtime miss is covered by the client's reconciliation poll,
 * so a failed lookup must never fail the webhook.
 */
async function publishMeetingChange(botId: string): Promise<void> {
  try {
    const ref = await getMeetingRefByBotId(botId);
    if (ref) publish(ref.orgId, { topic: "meeting", id: ref.id });
  } catch {
    /* poll fallback covers it */
  }
}

/**
 * Announce transcript growth.
 *
 * Separate from `publishMeetingChange` because the two want opposite handling:
 * a `meeting` signal tells clients to refetch the row, which is right for a
 * status flip and ruinous for an utterance — it made every line the bot heard
 * re-read the entire transcript-so-far AND reload the org's meeting list, for
 * every connected viewer. This one just says "there's more"; each client then
 * reads forward from its own cursor through the authz'd route.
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
 * Callback receiver for our self-hosted bot-service. Workers POST normalized
 * events, signed with BOT_SERVICE_SECRET in the `x-bot-signature` header:
 *   { type: "status",       botId, status }
 *   { type: "transcript",   botId, segment: { t, speaker, text } }
 *   { type: "chat",         botId, message: { id, sender?, text, at } } — one
 *     captured in-call chat message, persisted to the meeting record (#502)
 *   { type: "chat_command", botId, command, arg }  — a live Arctic chat
 *     command; unlike the others this one replies synchronously with the text
 *     to post back into the meeting chat (see lib/webhook-handlers.ts).
 *   { type: "notice",       botId, delivered }  — whether the recording notice
 *     reached the meeting chat (ARC-75); the meeting page warns when it did not.
 *   { type: "usage",        botId, usage }: what the meeting cost the bot's
 *     box (bot-service worker/usage.ts), once, after the terminal status.
 *   { type: "recording",    botId, recording: { ..., kind: "fullAudio" } }:
 *     the whole call's audio (ARC-165), published once when the call ends,
 *     queued for the post-meeting re-transcribe pass. A recording without a
 *     kind is a playable video segment and lands in `recordings[]` as before.
 *
 * A terminal status ("done" or "failed") may also carry `endReason` and
 * `meetDevice`: why the call ended, and Meet's answer to the bot's device
 * registration. Both are telemetry, validated and stored in the meeting's data.
 *
 * Every event but chat_command comes through the bot's outbox (bot-service
 * outbox.ts): in order, retried until answered, so possibly more than once.
 * Each branch must be safe to apply twice. The answer is the bot's
 * instruction: 2xx done, any other 4xx than 408/429 dropped for good, a 5xx
 * retried up to eight times.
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
      // The first segment also flips the meeting to "in_call". That's a row
      // change, not transcript growth, so it needs the `meeting` signal too —
      // once per call, not once per utterance.
      if (promoted) await publishMeetingChange(evt.botId);
      // Persist/respond first, then notify optional distribution extensions.
      // The generic dispatcher is a no-op when none are enabled; no feature
      // runtime or model work is imported on Arctic's hot webhook path.
      after(() => onTranscriptPersisted({ botId: evt.botId }));
    }
    return NextResponse.json({ ok: true });
  }

  if (evt.type === "chat" && evt.message) {
    const text = evt.message.text?.trim() || "";
    if (text) {
      // Same boundary rule as speaker ids: a sender is a display name that
      // becomes durable data — bounded, no control characters, else dropped.
      const sender = normalizeSpeakerId(evt.message.sender);
      // The bot's dedup id is already short (hashed bot-side); anything
      // oversized or missing gets a fresh id — the message lands, dedup for it
      // is lost.
      const rawId = typeof evt.message.id === "string" ? evt.message.id.trim() : "";
      await appendChatMessage(evt.botId, {
        id: rawId && rawId.length <= 256 ? rawId : newChatMessageId(),
        ...(typeof evt.message.at === "string" && evt.message.at ? { at: evt.message.at } : {}),
        ...(sender ? { sender } : {}),
        text,
      });
      // Chat is low-volume (unlike per-utterance transcript growth), so the
      // full `meeting` refetch signal is fine — an open meeting page shows the
      // message and any links it carried without waiting for the call to end.
      await publishMeetingChange(evt.botId);
    }
    return NextResponse.json({ ok: true });
  }

  if (evt.type === "status" && evt.status && VALID_STATUS.has(evt.status)) {
    // The code is the bot's classification of its own failure. Validated
    // against the app's union rather than trusted: this body arrives over the
    // network, and an unrecognised value would land in the meetings table as a
    // category nothing can read.
    const code =
      typeof evt.code === "string" && (MEETING_FAILURE_CODES as readonly string[]).includes(evt.code)
        ? (evt.code as MeetingFailureCode)
        : undefined;
    // Same rule for the telemetry: a value the app does not know is dropped,
    // never stored, and never a reason to refuse the status it rode in on.
    await applyStatus(evt.botId, evt.status, evt.reason, code, {
      endReason: normalizeEndReason(evt.endReason),
      meetDevice: normalizeMeetDevice(evt.meetDevice),
      transcriptHealth: normalizeTranscriptHealth(evt.transcriptHealth),
    });
    await publishMeetingChange(evt.botId);
    // On completion, name the meeting + seed a recap after the response is sent,
    // then publish AGAIN so the generated title/recap reaches open clients (the
    // first publish fired before autoTitle ran — a client that refetched on the
    // "done" nudge would otherwise see the pre-rename title until the next poll).
    // Once per bot, not once per "done": the bot retries a callback it never
    // saw answered, so the same "done" can arrive twice, and the old bot's
    // "done" after a rejoin finds no meeting at all. Not keyed on the status
    // moving either: Stop settles the row to "done" before the bot drains and
    // reports, and that report must still produce the notes.
    if (evt.status === "done" && (await claimFinishByBotId(evt.botId)))
      after(async () => {
        // Let optional extensions consume their final, possibly-short delta
        // before other enrichment. A title failure must not strand the event.
        await onMeetingFinished({ botId: evt.botId });
        await autoTitleByBotId(evt.botId);
        await publishMeetingChange(evt.botId);
        // Auto-enhance, behind the full-recording pass (ARC-165): when the bot
        // published a full-call capture, the transcript is re-done from it
        // first and the notes run on the final version; without one, this is
        // enqueueEnhance directly, exactly as before. Either way the notes are
        // on their way when this resolves truthy, and it publishes its own
        // state change and skips transcript-less meetings itself.
        const finished = await getMeetingByBotId(evt.botId);
        // The meeting-ended event waits for the notes; with none coming it
        // is announced here (lib/suite-events.ts announceMeetingEnded), and
        // the retranscribe job's settle path announces the same way when its
        // own enhance run has nothing to work with.
        if (finished && !(await enqueueRetranscribe(finished.id))) await announceMeetingEnded(finished.id);
      });
    return NextResponse.json({ ok: true });
  }

  if (evt.type === "chat_command" && evt.command) {
    // Resolve the ref BEFORE handling: `rejoin` swaps the row's bot_id to the
    // new bot, so publishing by evt.botId afterward would find no row. The
    // meeting id is stable across a rejoin, so capture it now and publish by id.
    const ref = await getMeetingRefByBotId(evt.botId);
    const { reply, action } = await handleChatCommand(evt.botId, evt.command, evt.arg || "");
    // `note` appends to rawNotes and `rejoin` swaps the botId — both mutate the
    // meeting, so push so the open panel reflects a chat command instantly (the
    // panel<->chat sync). `ask`-style commands don't mutate; an extra nudge is
    // harmless (the client debounces + refetches the same unchanged row).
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
    // The whole call's audio (ARC-165) files separately from the playable
    // videos: it is the re-transcribe pass's raw material, never a <video>.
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

  // `present` is the current roster snapshot (new bots); `names` is the legacy
  // field name for the same payload — accept either so an in-flight deploy skew
  // can't drop roster updates.
  const roster = Array.isArray(evt.present) ? evt.present : evt.names;
  if (evt.type === "participants" && Array.isArray(roster)) {
    const capturedAt =
      typeof evt.capturedAt === "string" && evt.capturedAt
        ? evt.capturedAt
        : new Date().toISOString();
    // Trim + drop empties defensively; the sender does the same but the
    // handler is atomic under redelivery so a stray "" here would waste a
    // read-modify-write for no gain.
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
    // Numbers only, each bounded. A malformed report is refused rather than
    // stored in part; the 400 tells the bot's outbox to drop it, not retry.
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
  /** For `notice`: whether the recording notice reached the meeting chat. */
  delivered?: unknown;
  botId: string;
  status?: MeetingStatus;
  /** Human-readable reason, sent with a `failed` status. */
  reason?: string;
  /** Machine-readable failure code, sent alongside `reason` (bot-service
   * worker/failureCode.ts). Validated against MEETING_FAILURE_CODES before it
   * is stored; an older bot sends none and the meeting records "unknown". */
  code?: string;
  /** With a terminal status: why the call ended (MEETING_END_REASONS). */
  endReason?: unknown;
  /** With a terminal status, on Meet: `{ httpStatus, flag }` (normalizeMeetDevice). */
  meetDevice?: unknown;
  /** With a terminal status: what the bot's audio chunks came to (normalizeTranscriptHealth). */
  transcriptHealth?: unknown;
  /** For `usage`: the bot's resource summary (normalizeBotUsage). */
  usage?: unknown;
  segment?: { id?: string; t?: number; tEnd?: unknown; speakerId?: unknown; source?: unknown; speaker?: string; text?: string };
  /** For `chat`: one captured in-call chat message (#502). `at` is the bot's
   * read-time ISO; `sender` is absent when the bot couldn't attribute it. */
  message?: { id?: string; sender?: unknown; text?: string; at?: string };
  recording?: {
    recordingId?: string;
    startedAt?: string;
    durationSec?: number;
    sizeBytes?: number;
    /** "fullAudio" marks the whole call's FLAC (ARC-165); absent is a video segment. */
    kind?: string;
    /** fullAudio only: ms later than the live transcript's timeline the file starts. */
    captureSkewMs?: number;
  };
  /** For `chat_command`: the parsed Arctic command from the meeting chat. */
  command?: string;
  arg?: string;
  /**
   * For `participants`: the CURRENT meeting roster at `capturedAt` (everyone
   * visible right now). Sent by the bot-service whenever the roster changes —
   * a join OR a leave — plus a final scrape at end-of-call, so the app can
   * reconstruct each person's join/leave/rejoin timeline. `names` is the legacy
   * field name for the same payload (older bots).
   */
  present?: string[];
  names?: string[];
  /** ISO of when the scrape ran (bot clock). */
  capturedAt?: string;
}
