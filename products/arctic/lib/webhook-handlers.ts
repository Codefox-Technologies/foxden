import "server-only";
import { newId } from "./ids";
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
 * True when this segment also moved the meeting's status, so the caller announces the meeting once, not per
 * line.
 */
export async function appendTranscript(
  botId: string,
  segment: TranscriptSegment,
): Promise<boolean> {
  // An atomic insert, so a redelivered segment changes nothing. Then the status moves to "in_call", never to
  // "recording": captions flow without video, and the red badge must mean video is recording.
  await appendTranscriptSegment(botId, segment);
  return markInCallByBotId(botId);
}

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
    // A terminal status replaces what an earlier bot said, so what this one did not say is cleared. Applied to a
    // row Stop already settled too, where the bot's own "done" lands.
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
    // A finished meeting never goes back to an earlier state.
    if (timed.status === "done" && status !== "failed") return timed;
    // Cleared on any recovery.
    const failureReason = status === "failed" ? reason?.trim() || timed.failureReason || null : null;
    // A `failed` with no code is "unknown"; null means a row from before failure codes.
    const failureCode =
      status === "failed" ? code || timed.failureCode || "unknown" : null;
    return { ...timed, status, failureReason, failureCode };
  });
  // Only when the status moves, so a redelivery rings once.
  if (after && before) await notifyBotStatus({ status: before }, after);
}

/** Appends: a call can produce several. Deduped by segment id, because callbacks can arrive twice. */
export async function appendRecording(botId: string, recording: MeetingRecording): Promise<void> {
  await patchMeetingByBotId(botId, (m) => {
    const existing = m.recordings ?? [];
    // The bot that wrote it: after a rejoin only this pair can still find the file.
    const next = appendRecordingDedup(existing, { ...recording, botId, botOrigin: m.botOrigin ?? null });
    if (next === existing) return m;
    return { ...m, recordings: next };
  });
}

/** Deduped by capture id and stamped with the bot that wrote it. */
export async function appendFullAudio(botId: string, fullAudio: MeetingFullAudio): Promise<void> {
  await patchMeetingByBotId(botId, (m) => {
    const existing = m.fullAudio ?? [];
    if (existing.some((f) => f.id === fullAudio.id)) return m;
    const next = [...existing, { ...fullAudio, botId, botOrigin: m.botOrigin ?? null }];
    return { ...m, fullAudio: next };
  });
}

/**
 * Only high-confidence matches name a speaker, and a user's own `speakerNames` always win. Never log the
 * names.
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
      // No empty {} on a meeting that had `speakerNames === undefined`.
      speakerNames: Object.keys(speakerNames).length > 0 ? speakerNames : m.speakerNames,
    };
  });
}

export function newSegmentId(): string {
  return newId("seg");
}

/** For a message that arrived without one: it is kept, but not deduped. */
export function newChatMessageId(): string {
  return newId("chat");
}

/** The words to post, and an action for the worker to run, set only for "agent". */
export interface ChatCommandResult {
  reply: string;
  action?: ChatAgentAction;
}

/** Reads the transcript from the meeting, never from the request. */
export async function handleChatCommand(
  botId: string,
  command: string,
  arg: string
): Promise<ChatCommandResult> {
  const m = await getMeetingByBotId(botId);
  if (!m) return { reply: "Sorry, I couldn't find this meeting." };

  if (command === "agent") {
    const result = await withAiPrincipal(m.orgId, () => agentChatReply(arg, m.title, m.transcript, m.invitedAttendees), m.createdBy);
    if (result.action === "note" && result.note) {
      await appendRawNote(botId, result.note);
      return { reply: result.reply || `Noted: "${result.note}"` };
    }
    return { reply: result.reply, action: result.action === "note" ? "help" : result.action };
  }

  if (command === "note") {
    const note = arg.trim();
    if (!note)
      return { reply: `Tell me what to note: e.g. "@${brand().handle} note follow up with Sam".` };
    await appendRawNote(botId, note);
    return { reply: `Noted: "${note}"` };
  }

  if (command === "rejoin") {
    // Simulated mode has no real bot, and would only replay the canned transcript.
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
      // Usually every instance is busy: the caller must not leave the call without a replacement.
      return {
        reply: `Couldn't dispatch a fresh bot: ${err instanceof Error ? err.message : "unknown error"}. Staying in the call.`,
      };
    }
    // Before the old bot leaves, so the new bot's callbacks find the meeting. `status: "scheduled"` keeps
    // isActive() true.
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

  const prior = command === "ask" ? await priorMeetings(m) : [];
  const handle = (await orgBrand(m.orgId)).handle;
  return {
    // The org's own handle, so the help names the trigger this call answers to.
    reply: await withAiPrincipal(m.orgId, () =>
      answerChatCommand(command, arg, m.title, m.transcript, m.invitedAttendees, prior, handle),
      m.createdBy,
    ),
  };
}

async function appendRawNote(botId: string, note: string): Promise<void> {
  const line = `- ${note}`;
  await patchMeetingByBotId(botId, (cur) => ({
    ...cur,
    rawNotes: cur.rawNotes ? `${cur.rawNotes}\n${line}` : line,
  }));
}

/** Safe to replace, unlike one a person typed. */
function isGeneratedTitle(title: string, platform: Platform): boolean {
  const t = title.trim();
  return (
    t === `${PLATFORM_META[platform].label} meeting` ||
    t === "Simulated meeting" ||
    t === "Untitled meeting" ||
    t === ""
  );
}

/** Only over a generated title, and a summary only when there is none. Best effort. */
export async function autoTitleByBotId(botId: string): Promise<void> {
  const m = await getMeetingByBotId(botId);
  if (!m || m.transcript.length === 0 || !isGeneratedTitle(m.title, m.platform)) return;
  const { title, tldr } = await withAiPrincipal(m.orgId, () =>
    generateTitleAndRecap(m.title, m.transcript, m.invitedAttendees),
    m.createdBy,
  );
  // Rewrites the whole doc, so it can race another write to it. The transcript is not at risk: it is not in the
  // doc, and the bot sends in order, so no line can arrive after "done".
  await patchMeetingByBotId(botId, (cur) => ({
    ...cur,
    title: isGeneratedTitle(cur.title, cur.platform) ? title : cur.title,
    summary: cur.summary ?? (tldr ? { tldr, decisions: [], actionItems: [], topics: [] } : cur.summary),
  }));
}
