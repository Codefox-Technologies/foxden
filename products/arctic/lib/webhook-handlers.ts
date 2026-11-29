import "server-only";
import {
  appendTranscriptSegment,
  getMeetingByBotId,
  markInCallByBotId,
  patchMeetingByBotId,
} from "./db";
import {
  agentChatReply,
  answerChatCommand,
  generateTitleAndRecap,
  type ChatAgentAction,
} from "./anthropic";
import { activeProvider, createBot } from "./bot";
import { mergePresence, seedSpeakerNames } from "./participant-match";
import { notifyBotStatus } from "./notifications";
import { timeInCall } from "./call-time";
import { priorMeetings } from "./meeting-history";
import { raiseBrief } from "./raise";
import { brand } from "./brand";
import { orgBrand } from "./org-brand";
import { withAiPrincipal } from "./playground-limits";
import {
  appendRecordingDedup,
  PLATFORM_META,
  type MeetDeviceSnapshot,
  type TranscriptHealth,
  type MeetingEndReason,
  type MeetingFullAudio,
  type MeetingRecording,
  type MeetingFailureCode,
  type MeetingStatus,
  type Platform,
  type TranscriptSegment,
} from "./types";

/**
 * Shared logic for folding bot events into a meeting, used by both webhook
 * receivers (Recall and our self-hosted bot-service). Lookups are by botId via
 * patchMeetingByBotId (lib/db.ts).
 */

/**
 * Returns true when this segment also promoted the meeting's status (i.e. it
 * was the first one) — the caller uses that to publish a `meeting` signal
 * alongside the `transcript` one, exactly once per call rather than per line.
 */
export async function appendTranscript(
  botId: string,
  segment: TranscriptSegment,
): Promise<boolean> {
  // Atomic + idempotent insert (no whole-doc read-modify-write → no lost updates,
  // and a redelivered seg_id is a no-op). Then heal the status ladder: a
  // segment proves the bot is in the call, so promote pre-call states to
  // "in_call" — but NEVER to "recording". Captions flow in transcript-only
  // mode too, and the red REC badge must mean actual recording (the
  // bot-service emits "recording" itself once ffmpeg is truly running).
  await appendTranscriptSegment(botId, segment);
  return markInCallByBotId(botId);
}

/** What a terminal status says about how the call went, already validated. */
export interface StatusOutcome {
  endReason?: MeetingEndReason;
  meetDevice?: MeetDeviceSnapshot;
  transcriptHealth?: TranscriptHealth;
}

export async function applyStatus(
  botId: string,
  status: MeetingStatus,
  reason?: string,
  code?: MeetingFailureCode,
  outcome: StatusOutcome = {}
): Promise<void> {
  let before: MeetingStatus | undefined;
  const after = await patchMeetingByBotId(botId, (current) => {
    before = current.status;
    // A terminal status replaces what an earlier bot said about its call, so
    // the two fields always describe this bot: what it did not say is
    // cleared. An end reason only means something beside "done". Applied to a
    // row Stop already settled too, which is where the bot's own "done" lands.
    const m =
      status === "done" || status === "failed"
        ? {
            ...current,
            endReason: status === "done" ? outcome.endReason : undefined,
            meetDevice: outcome.meetDevice,
            transcriptHealth: outcome.transcriptHealth,
          }
        : current;
    const timed = timeInCall(m, status, new Date());
    // Don't regress a finished meeting back to an earlier state.
    if (timed.status === "done" && status !== "failed") return timed;
    // Carry a human failure reason when failing; clear it on any recovery.
    const failureReason = status === "failed" ? reason?.trim() || timed.failureReason || null : null;
    // Same rule for the code, with one difference: a `failed` with no code at
    // all is itself a fact worth recording, so it lands as "unknown" rather
    // than null. Null means "this row predates the taxonomy".
    const failureCode =
      status === "failed" ? code || timed.failureCode || "unknown" : null;
    return { ...timed, status, failureReason, failureCode };
  });
  // The owner's bell: the notetaker could not get in, or is in a lobby
  // (lib/notifications.ts). Only on the move, so a redelivery rings once.
  if (after && before) await notifyBotStatus({ status: before }, after);
}

/**
 * Fold one finished recording segment into the meeting. A call can produce many
 * (one per start/stop), so this APPENDS to `recordings[]` rather than replacing —
 * deduped by segment id because the bot-service's callbacks are at-least-once and
 * a redelivery must not double-add. Order preserved (append at the end); the read
 * path (`normalizeRecordings`) has already lifted any legacy single recording
 * into `recordings[]`, so `m.recordings` is always present here.
 */
export async function appendRecording(botId: string, recording: MeetingRecording): Promise<void> {
  await patchMeetingByBotId(botId, (m) => {
    const existing = m.recordings ?? [];
    // Stamped with the bot that wrote it: a later rejoin moves the meeting to
    // a new bot, and only this pair can still find the file (types.ts).
    const next = appendRecordingDedup(existing, { ...recording, botId, botOrigin: m.botOrigin ?? null });
    if (next === existing) return m; // redelivery — no-op (same array reference)
    return { ...m, recordings: next };
  });
}

/**
 * Fold one finished full-call audio capture into the meeting (ARC-165). Same
 * at-least-once contract as appendRecording: deduped by capture id, stamped
 * with the bot that wrote it. Kept apart from `recordings[]`, which is the
 * playable-video list; this array is the re-transcribe queue's raw material.
 */
export async function appendFullAudio(botId: string, fullAudio: MeetingFullAudio): Promise<void> {
  await patchMeetingByBotId(botId, (m) => {
    const existing = m.fullAudio ?? [];
    if (existing.some((f) => f.id === fullAudio.id)) return m; // redelivery
    const next = [...existing, { ...fullAudio, botId, botOrigin: m.botOrigin ?? null }];
    return { ...m, fullAudio: next };
  });
}

/**
 * Fold a fresh roster scrape from the bot-service into the meeting record.
 * Reconciles each detected name against the meeting's `invitedAttendees` (see
 * lib/participant-match.ts) and auto-seeds `speakerNames` for high-confidence
 * matches ONLY — medium matches sit on the detected list for the UI to show
 * but never overwrite a transcript label.
 *
 * User-edited `speakerNames` always win: the merge is `{ ...seeds, ...existing }`,
 * mirroring the resolveSpeakers merge in lib/anthropic.ts.
 *
 * Names are never logged.
 */
export async function handleParticipantsDetected(
  botId: string,
  present: string[],
  capturedAt: string,
): Promise<void> {
  if (!present || present.length === 0) return;
  await patchMeetingByBotId(botId, (m) => {
    const detected = mergePresence(
      m.detectedParticipants,
      present,
      capturedAt,
      m.invitedAttendees,
    );
    const seeds = seedSpeakerNames(detected);
    const speakerNames = { ...seeds, ...(m.speakerNames ?? {}) };
    return {
      ...m,
      detectedParticipants: detected,
      // Only assign speakerNames when we actually produced a rename, so a run
      // with zero high-confidence hits doesn't materialize an empty {} on
      // meetings that used to have `speakerNames === undefined`.
      speakerNames: Object.keys(speakerNames).length > 0 ? speakerNames : m.speakerNames,
    };
  });
}

export function newSegmentId(): string {
  return `seg_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

/** Fallback id for a chat message that arrived without one (dedup is lost for
 * that message, but it still lands). */
export function newChatMessageId(): string {
  return `chat_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

/**
 * What the app sends back for one chat command: the words to post, plus an
 * optional action the *worker* should run (only ever set on the free-form
 * "agent" path — a typed verb was already classified worker-side).
 */
export interface ChatCommandResult {
  reply: string;
  action?: ChatAgentAction;
}

/**
 * Answer a live Arctic chat command from an in-progress meeting.
 * The bot-service sends only the command + arg — the transcript-so-far already
 * lives here (each segment is appended as it's transcribed), so this reads it
 * fresh from the meeting rather than trusting a copy shipped over the wire.
 */
export async function handleChatCommand(
  botId: string,
  command: string,
  arg: string
): Promise<ChatCommandResult> {
  const m = await getMeetingByBotId(botId);
  if (!m) return { reply: "Sorry, I couldn't find this meeting." };

  // Free-form: anything that isn't one of the worker's fixed verbs. The model
  // reads the intent and may name an action back for the worker to run.
  if (command === "agent") {
    const result = await withAiPrincipal(m.orgId, () => agentChatReply(arg, m.title, m.transcript, m.invitedAttendees), m.createdBy);
    if (result.action === "note" && result.note) {
      await appendRawNote(botId, result.note);
      return { reply: result.reply || `Noted: "${result.note}"` };
    }
    return { reply: result.reply, action: result.action === "note" ? "help" : result.action };
  }

  // Deliberately transcript-free: `raise` answers from Linear, CI and this
  // group's own unfinished commitments — not from what has been said — so it
  // works the moment the bot lands, before there is any transcript to read.
  if (command === "raise" || command === "flag") {
    return { reply: await raiseBrief(m) };
  }

  if (command === "note") {
    const note = arg.trim();
    if (!note)
      return { reply: `Tell me what to note: e.g. "@${brand().handle} note follow up with Sam".` };
    await appendRawNote(botId, note);
    return { reply: `Noted: "${note}"` };
  }

  if (command === "rejoin") {
    // Simulated mode has no real bot to respawn — a "fresh bot" would just
    // re-run the canned transcript, so refuse plainly rather than pretending.
    if (activeProvider() !== "selfhosted") {
      return { reply: "Rejoin isn't available in demo mode (no real bot to respawn)." };
    }
    let created;
    try {
      created = await createBot(m.meetingUrl, {
        meetingId: m.id,
        meetingTitle: m.title,
        visibility: m.visibility ?? "org",
        orgId: m.orgId,
      });
    } catch (err) {
      // Every self-hosted instance busy/unreachable is the common case here;
      // don't let the caller leave the call if we can't put a replacement in.
      return {
        reply: `Couldn't dispatch a fresh bot: ${err instanceof Error ? err.message : "unknown error"}. Staying in the call.`,
      };
    }
    // Swap the meeting's botId to the new one BEFORE the old bot's leave lands,
    // so the new bot's callbacks (which arrive keyed by its own id) find the
    // meeting. `status: "scheduled"` also matches the initial-dispatch state
    // the app's isActive() checks use to keep polling for live updates.
    await patchMeetingByBotId(botId, (cur) => ({
      ...cur,
      botId: created.id,
      botOrigin: created.origin ?? cur.botOrigin,
      botDispatchedAt: new Date().toISOString(),
      status: "scheduled",
      failureReason: null,
      failureCode: null,
    }));
    return { reply: "Rejoining now: fresh bot on the way (transcript continues in the same meeting)." };
  }

  // `ask` gets the earlier instances of this recurring meeting; summarize and
  // actions stay strictly about the call in progress, which is what they say.
  const prior = command === "ask" ? await priorMeetings(m) : [];
  const handle = (await orgBrand(m.orgId)).handle;
  return {
    // The org's handle, so "Try @… help" names the trigger this call shows.
    reply: await withAiPrincipal(m.orgId, () =>
      answerChatCommand(command, arg, m.title, m.transcript, m.invitedAttendees, prior, handle),
      m.createdBy,
    ),
  };
}

/** Append one bullet to the meeting's raw notes (the `note` verb, typed or inferred). */
async function appendRawNote(botId: string, note: string): Promise<void> {
  const line = `- ${note}`;
  await patchMeetingByBotId(botId, (cur) => ({
    ...cur,
    rawNotes: cur.rawNotes ? `${cur.rawNotes}\n${line}` : line,
  }));
}

/** A title we generated (vs. one the user typed) — safe to auto-replace. */
function isGeneratedTitle(title: string, platform: Platform): boolean {
  const t = title.trim();
  return (
    t === `${PLATFORM_META[platform].label} meeting` ||
    t === "Simulated meeting" ||
    t === "Untitled meeting" ||
    t === ""
  );
}

/**
 * When a meeting finishes, name it + drop a 1–2 line recap from the transcript,
 * so the list shows "Q3 planning sync" instead of "Google Meet meeting". Only
 * touches a still-generated title (never clobbers a user's) and only seeds a
 * summary when none exists (Enhance later writes the full one). Best-effort.
 */
export async function autoTitleByBotId(botId: string): Promise<void> {
  const m = await getMeetingByBotId(botId);
  if (!m || m.transcript.length === 0 || !isGeneratedTitle(m.title, m.platform)) return;
  const { title, tldr } = await withAiPrincipal(m.orgId, () =>
    generateTitleAndRecap(m.title, m.transcript, m.invitedAttendees),
    m.createdBy,
  );
  // NOTE: patchMeetingByBotId is a read-modify-write of the whole doc, so this
  // could race another doc write (a roster update, a notice). The transcript
  // is not at risk: it lives in transcript_segments, never in the doc, and the
  // bot's outbox delivers in order, one request at a time, so no line the bot
  // emitted before "done" can arrive after it.
  await patchMeetingByBotId(botId, (cur) => ({
    ...cur,
    title: isGeneratedTitle(cur.title, cur.platform) ? title : cur.title,
    summary: cur.summary ?? (tldr ? { tldr, decisions: [], actionItems: [], topics: [] } : cur.summary),
  }));
}
