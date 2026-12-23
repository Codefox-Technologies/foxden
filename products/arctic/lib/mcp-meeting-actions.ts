import "server-only";
import { withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import {
  arabicTranscriptRoute,
  askMeetingRoute,
  getCorrectionsRoute,
  recordingControlRoute,
  redactMeetingRoute,
  undoCorrectionRoute,
} from "./meeting-handlers";
import type { McpToolset } from "./mcp-server";
import { errorResult, fromRoute, jsonResult, routeRequest, sessionOf, type Handler } from "./mcp-kit";

/** Every tool runs the route's own code as the caller (lib/meeting-handlers.ts). */

const meetingIdOf = (args: Record<string, unknown>) =>
  typeof args.meeting_id === "string" ? args.meeting_id.trim() : "";

const missingMeetingId = () =>
  errorResult("meeting_id is required: the id from list_meetings or search_meetings.");

const meetingPath = (id: string, rest = "") => `/api/meetings/${encodeURIComponent(id)}${rest}`;

const transcribeMeetingInArabicTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  const res = await arabicTranscriptRoute(sessionOf(ctx), id);
  if (!res.ok) return fromRoute(res);
  return jsonResult({
    meetingId: id,
    state: "queued",
    message:
      "Queued. The transcript is being written again in Arabic, then the notes are rewritten from it. An hour-long " +
      "call takes about 20 minutes: call get_meeting later to read it.",
  });
};

const askMeetingTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  const question = typeof args.question === "string" ? args.question : "";
  if (!question.trim()) return errorResult("question is required: what you want to know about the meeting.");
  const history = Array.isArray(args.history) ? args.history : undefined;
  const res = await askMeetingRoute(sessionOf(ctx), routeRequest("POST", meetingPath(id, "/ask"), { body: { question, history } }), id);
  if (!res.ok) return fromRoute(res);
  // Written by the AI from what was said in the call: words from the room.
  return withUntrustedNote(jsonResult({ meetingId: id, answer: await res.text() }));
};

const setMeetingRecordingTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  if (args.recording !== "start" && args.recording !== "stop") {
    return errorResult('recording must be "start" or "stop".');
  }
  return fromRoute(
    await recordingControlRoute(sessionOf(ctx), routeRequest("PATCH", meetingPath(id, "/bot"), { body: { recording: args.recording } }), id),
  );
};

const removeMeetingPartTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  const body: Record<string, unknown> = { target: args.target };
  if (args.target === "transcript") body.segIds = args.segment_ids;
  if (args.target === "notes") Object.assign(body, { line: args.line, text: args.text });
  if (args.target === "summary") {
    body.field = args.field;
    if (args.field === "actionItems") body.id = args.item_id;
    if (args.field === "decisions" || args.field === "topics") Object.assign(body, { index: args.index, text: args.text });
  }
  const res = await redactMeetingRoute(sessionOf(ctx), routeRequest("POST", meetingPath(id, "/redact"), { body }), id);
  if (!res.ok) {
    if (res.status === 400) {
      return errorResult(
        "Name the part to remove: target transcript with segment_ids (get_meeting → transcript.segmentIds); " +
          "notes with line (0-based) and that line's exact text; or summary with field tldr, actionItems " +
          "(item_id), decisions or topics (index and its exact text). Nothing was removed.",
      );
    }
    return fromRoute(res);
  }
  return jsonResult({ meetingId: id, removed: body, message: "Removed for good: it no longer appears anywhere in the meeting." });
};

const getTranscriptCorrectionsTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  return fromRoute(await getCorrectionsRoute(sessionOf(ctx), id), { untrusted: true });
};

const undoTranscriptCorrectionTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  const correctionId = typeof args.correction_id === "string" ? args.correction_id.trim() : "";
  if (!correctionId) return errorResult("correction_id is required: an id from get_transcript_corrections.");
  return fromRoute(
    await undoCorrectionRoute(sessionOf(ctx), routeRequest("POST", meetingPath(id, "/corrections"), { body: { correctionId } }), id),
    { untrusted: true },
  );
};

const MEETING_ID = { type: "string", description: "Meeting id from list_meetings or search_meetings" } as const;

export const meetingActionsToolset: McpToolset = [
  {
    def: {
      name: "ask_meeting",
      title: "Ask a question about a meeting",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Ask the meeting page's Ask box a question about one meeting: the AI answers from its transcript, " +
        "summary, notes, the chat, and earlier meetings of the same series you can open. Pass the earlier " +
        "turns as history to keep a conversation going. Refused where the install sends questions to another " +
        "assistant. For a fact you can read yourself, prefer get_meeting.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: MEETING_ID,
          question: { type: "string", description: "What you want to know about the meeting" },
          history: {
            type: "array",
            description: "Earlier turns of this conversation, oldest first (the last 12 are used)",
            items: {
              type: "object",
              properties: {
                role: { type: "string", enum: ["user", "assistant"], description: "Who said it" },
                content: { type: "string", description: "What was said" },
              },
              required: ["role", "content"],
            },
          },
        },
        required: ["meeting_id", "question"],
      },
    },
    handler: askMeetingTool,
  },
  {
    def: {
      name: "set_meeting_recording",
      title: "Start or stop the screen recording",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      description:
        "Start or stop the notetaker's screen recording in a live call, as the meeting page's record button " +
        "does; the transcript carries on either way. Works only while the notetaker is in the call. Anyone " +
        "who can see the meeting. The recording is downloaded with download_recording.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: MEETING_ID,
          recording: { type: "string", enum: ["start", "stop"], description: "start or stop the recorder" },
        },
        required: ["meeting_id", "recording"],
      },
    },
    handler: setMeetingRecordingTool,
  },
  {
    def: {
      name: "transcribe_meeting_in_arabic",
      title: "Write a meeting's transcript again in Arabic",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      confirm: { arg: "meeting_id" },
      description:
        "Write a finished call's transcript again with the Arabic model, for a call whose people spoke Arabic. It " +
        "REPLACES the transcript, then the notes and summary are rewritten from it. Needs Arabic transcripts on " +
        "(Settings) and the call's audio, which Arctic keeps for a day after the call while that setting is on. " +
        "Not for imports (choose language ar when importing instead). The meeting's owner only. Runs in the " +
        "background: call get_meeting later.",
      inputSchema: { type: "object", properties: { meeting_id: MEETING_ID }, required: ["meeting_id"] },
    },
    handler: transcribeMeetingInArabicTool,
  },
  {
    def: {
      name: "remove_meeting_part",
      title: "Remove part of a meeting for good",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      confirm: { arg: "meeting_id" },
      description:
        "Delete part of a meeting permanently: transcript lines (segment_ids from get_meeting → " +
        "transcript.segmentIds), one line of the AI notes, or one part of the summary (the TL;DR, an action " +
        "item, a decision or a topic). The text is really gone, not hidden. The meeting's owner only; refused " +
        "while the call is live or a summary is being written.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: MEETING_ID,
          target: { type: "string", enum: ["transcript", "notes", "summary"], description: "Which part of the meeting" },
          segment_ids: { type: "array", items: { type: "string" }, description: "With transcript: the lines' ids" },
          line: { type: "integer", minimum: 0, description: "With notes: the 0-based line number in the notes" },
          field: {
            type: "string",
            enum: ["tldr", "actionItems", "decisions", "topics"],
            description: "With summary: which part of it",
          },
          item_id: { type: "string", description: "With summary actionItems: the action item's id" },
          index: { type: "integer", minimum: 0, description: "With summary decisions or topics: its 0-based position" },
          text: { type: "string", description: "With notes, decisions or topics: the exact text being removed, as a check" },
        },
        required: ["meeting_id", "target"],
      },
    },
    handler: removeMeetingPartTool,
  },
  {
    def: {
      name: "get_transcript_corrections",
      title: "Read a meeting's transcript corrections",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read the names and terms Arctic corrected in a meeting's transcript after the call (what was heard, " +
        "what it became, and whether the owner undid it). Empty with enabled=false where corrections are off. " +
        "Anyone who can see the meeting. undo_transcript_correction puts one back.",
      inputSchema: { type: "object", properties: { meeting_id: MEETING_ID }, required: ["meeting_id"] },
    },
    handler: getTranscriptCorrectionsTool,
  },
  {
    def: {
      name: "undo_transcript_correction",
      title: "Undo a transcript correction",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Undo one correction in a meeting's transcript, so the corrected word goes back to what was heard. The meeting's " +
        "owner only. Ids come from get_transcript_corrections.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: MEETING_ID,
          correction_id: { type: "string", description: "The correction's id from get_transcript_corrections" },
        },
        required: ["meeting_id", "correction_id"],
      },
    },
    handler: undoTranscriptCorrectionTool,
  },
];
