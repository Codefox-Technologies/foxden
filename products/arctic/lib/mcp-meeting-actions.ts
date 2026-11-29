import "server-only";
import { fileToolResult } from "@codefox/shared/mcp/file-result.ts";
import { withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import type { SidecarActionName } from "../features/sidecar/types";
import type { CallType } from "../features/sidecar/agent-assist/server/call-type";
import { isSidecarEnabled } from "../features/sidecar/config";
import { isAgentAssistEnabled } from "../features/sidecar/agent-assist/config";
import { isBrandMomentEnabled } from "../features/sidecar/brand-moment/config";
import {
  askMeetingRoute,
  getCorrectionsRoute,
  recordingControlRoute,
  redactMeetingRoute,
  undoCorrectionRoute,
} from "./meeting-handlers";
import type { McpToolset } from "./mcp-server";
import { errorResult, fromRoute, jsonResult, routeRequest, sessionOf, type Handler } from "./mcp-kit";

/**
 * The meeting page's other buttons over MCP: ask a question about a meeting,
 * start or stop the screen recorder, remove part of a meeting for good, the
 * transcript corrections and their undo, and the Sidecar console with its
 * Agent Assist and brand-moment panels (each only where the install has it).
 *
 * Every tool runs the route's own code as the caller: lib/meeting-handlers.ts
 * for the first four, and the Sidecar features' own route modules (handed the
 * caller's session) for the rest, which are imported only when the feature is
 * on, exactly as their routes do.
 */

const meetingIdOf = (args: Record<string, unknown>) =>
  typeof args.meeting_id === "string" ? args.meeting_id.trim() : "";

const missingMeetingId = () =>
  errorResult("meeting_id is required: the id from list_meetings or search_meetings.");

const params = (id: string) => ({ params: Promise.resolve({ id }) });

const meetingPath = (id: string, rest = "") => `/api/meetings/${encodeURIComponent(id)}${rest}`;

// ---- Ask ------------------------------------------------------------------------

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

// ---- The recorder ---------------------------------------------------------------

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

// ---- Removing part of a meeting ------------------------------------------------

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

// ---- Transcript corrections ----------------------------------------------------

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

// ---- Sidecar, Agent Assist and the brand moment ---------------------------------

const notOnThisInstall = (what: string) =>
  errorResult(`${what} is not part of this install, so there is nothing to read or do. Retrying will not help.`);

const SIDECAR_ACTIONS = [
  "capture",
  "explore",
  "draft_response",
  "mark_asked",
  "mark_resolved",
  "dismiss",
  "red_team",
  "architecture",
  "estimate",
  "prototype",
  "live_prd",
  "follow_up",
] as const satisfies readonly SidecarActionName[];

const CALL_TYPES = ["sales_discovery", "client_delivery", "internal_standup", "other"] as const satisfies readonly CallType[];

const getSidecarTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  if (!isSidecarEnabled()) return notOnThisInstall("Sidecar");
  const { getSidecarRoute } = await import("../features/sidecar/server");
  return fromRoute(await getSidecarRoute(routeRequest("GET", meetingPath(id, "/sidecar")), params(id), sessionOf(ctx)), { untrusted: true });
};

const operateSidecarTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  if (!isSidecarEnabled()) return notOnThisInstall("Sidecar");
  const body: Record<string, unknown> = { type: args.type };
  if (args.type === "command") body.command = args.command;
  if (args.type === "action") {
    body.action = args.action;
    if (args.insight_id !== undefined) body.insightId = args.insight_id;
  }
  const { postSidecarRoute } = await import("../features/sidecar/server");
  return fromRoute(await postSidecarRoute(routeRequest("POST", meetingPath(id, "/sidecar"), { body }), params(id), sessionOf(ctx)), {
    untrusted: true,
  });
};

const getAgentAssistTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  if (!isAgentAssistEnabled()) return notOnThisInstall("Agent Assist");
  const { getAgentAssistRoute } = await import("../features/sidecar/agent-assist/server");
  return fromRoute(await getAgentAssistRoute(routeRequest("GET", meetingPath(id, "/agent-assist")), params(id), sessionOf(ctx)), {
    untrusted: true,
  });
};

const operateAgentAssistTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  if (!isAgentAssistEnabled()) return notOnThisInstall("Agent Assist");
  // The route's parser takes exact key sets, so only the keys this type uses.
  const body: Record<string, unknown> = { type: args.type };
  if (args.type === "set_call_type") body.callType = args.call_type;
  if (args.type === "card") Object.assign(body, { cardId: args.card_id, action: args.card_action });
  const { postAgentAssistRoute } = await import("../features/sidecar/agent-assist/server");
  return fromRoute(await postAgentAssistRoute(routeRequest("POST", meetingPath(id, "/agent-assist"), { body }), params(id), sessionOf(ctx)), {
    untrusted: true,
  });
};

const getBrandMomentTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  if (!isBrandMomentEnabled()) return notOnThisInstall("The brand moment");
  const { getBrandMomentRoute } = await import("../features/sidecar/brand-moment/server");
  return fromRoute(await getBrandMomentRoute(routeRequest("GET", meetingPath(id, "/brand-moment")), params(id), sessionOf(ctx)));
};

const operateBrandMomentTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  if (!isBrandMomentEnabled()) return notOnThisInstall("The brand moment");
  const body: Record<string, unknown> = { action: args.action };
  if (args.action === "compose") Object.assign(body, { label: args.label, accent: args.accent, domain: args.domain, logo: args.logo });
  const { postBrandMomentRoute } = await import("../features/sidecar/brand-moment/server");
  return fromRoute(await postBrandMomentRoute(routeRequest("POST", meetingPath(id, "/brand-moment"), { body }), params(id), sessionOf(ctx)));
};

const downloadBrandMomentPreviewTool: Handler = async (ctx, args) => {
  const id = meetingIdOf(args);
  if (!id) return missingMeetingId();
  if (!isBrandMomentEnabled()) return notOnThisInstall("The brand moment");
  const asset = typeof args.asset_id === "string" ? args.asset_id.trim() : "";
  if (!asset) return errorResult("asset_id is required: the clip's asset id from get_brand_moment.");
  const { getBrandMomentPreviewRoute } = await import("../features/sidecar/brand-moment/server");
  const res = await getBrandMomentPreviewRoute(
    routeRequest("GET", meetingPath(id, "/brand-moment/preview"), { query: { asset } }),
    params(id),
    sessionOf(ctx),
  );
  if (!res.ok) return fromRoute(res);
  return fileToolResult(
    { bytes: new Uint8Array(await res.arrayBuffer()), mimeType: "video/webm", fileName: `brand-moment-${asset}.webm` },
    { meetingId: id, assetId: asset },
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
  {
    def: {
      name: "get_sidecar",
      title: "Read a meeting's Sidecar",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read the Sidecar console of a meeting: whether it is running, the insights it drew from the call " +
        "(questions, risks, decisions, each with its id and evidence) and the drafts it wrote. Only where the " +
        "install has Sidecar. Anyone who can see the meeting; operate_sidecar drives it.",
      inputSchema: { type: "object", properties: { meeting_id: MEETING_ID }, required: ["meeting_id"] },
    },
    handler: getSidecarTool,
  },
  {
    def: {
      name: "operate_sidecar",
      title: "Operate a meeting's Sidecar",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Drive a meeting's Sidecar as its console buttons do: type start, pause, resume or refresh; command " +
        "with an instruction in command; or action with one of its actions (on an insight, give insight_id " +
        "from get_sidecar). Starting it lets the AI read the call. The meeting's owner or a manager only.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: MEETING_ID,
          type: {
            type: "string",
            enum: ["start", "pause", "resume", "refresh", "command", "action"],
            description: "What to do",
          },
          command: { type: "string", description: "With command: the instruction for Sidecar, up to 1,500 characters" },
          action: { type: "string", enum: [...SIDECAR_ACTIONS], description: "With action: which action" },
          insight_id: { type: "string", description: "With an action on an insight: its id from get_sidecar" },
        },
        required: ["meeting_id", "type"],
      },
    },
    handler: operateSidecarTool,
  },
  {
    def: {
      name: "get_agent_assist",
      title: "Read a meeting's Agent Assist",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read the Agent Assist panel of a meeting: whether it is armed, the call type in force, and the cards " +
        "it raised during the call (each with its id). Only where the install has Agent Assist. Anyone who " +
        "can see the meeting; operate_agent_assist drives it.",
      inputSchema: { type: "object", properties: { meeting_id: MEETING_ID }, required: ["meeting_id"] },
    },
    handler: getAgentAssistTool,
  },
  {
    def: {
      name: "operate_agent_assist",
      title: "Operate a meeting's Agent Assist",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Drive a meeting's Agent Assist as its panel does: type arm or disarm; help to ask for a card now; " +
        "set_call_type with call_type; or card to mark a card useful or dismissed (card_id from " +
        "get_agent_assist, card_action). The meeting's owner or a manager only.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: MEETING_ID,
          type: { type: "string", enum: ["arm", "disarm", "help", "set_call_type", "card"], description: "What to do" },
          call_type: { type: "string", enum: [...CALL_TYPES], description: "With set_call_type: the kind of call" },
          card_id: { type: "string", description: "With card: the card's id from get_agent_assist" },
          card_action: { type: "string", enum: ["useful", "dismissed"], description: "With card: useful or dismissed" },
        },
        required: ["meeting_id", "type"],
      },
    },
    handler: operateAgentAssistTool,
  },
  {
    def: {
      name: "get_brand_moment",
      title: "Read a meeting's brand moment",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read the brand-moment panel of a meeting: the short branded clip composed for it (its asset id and " +
        "state) and whether it can be presented in the call. Only where the install has it. Anyone who can " +
        "see the meeting; download_brand_moment_preview fetches the clip.",
      inputSchema: { type: "object", properties: { meeting_id: MEETING_ID }, required: ["meeting_id"] },
    },
    handler: getBrandMomentTool,
  },
  {
    def: {
      name: "operate_brand_moment",
      title: "Compose, present or discard a brand moment",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Drive a meeting's brand moment: action compose makes the clip from a logo (base64), a label and an " +
        "accent colour; present plays it into the live call through the notetaker's camera; discard throws " +
        "the composed clip away. The meeting's owner or a manager only.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: MEETING_ID,
          action: { type: "string", enum: ["compose", "present", "discard"], description: "What to do" },
          label: { type: "string", description: "With compose: the name on the clip, up to 120 characters" },
          accent: { type: "string", description: "With compose: the accent colour, as #rrggbb" },
          domain: { type: "string", description: "With compose: the company's web domain, optional" },
          logo: { type: "string", description: "With compose: the logo image as base64 or a data: URL" },
        },
        required: ["meeting_id", "action"],
      },
    },
    handler: operateBrandMomentTool,
  },
  {
    def: {
      name: "download_brand_moment_preview",
      title: "Download a brand moment's clip",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Download the composed brand-moment clip of a meeting as a video file (WebM), to check it before it " +
        "is presented. asset_id comes from get_brand_moment. Anyone who can see the meeting.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: MEETING_ID,
          asset_id: { type: "string", description: "The clip's asset id from get_brand_moment" },
        },
        required: ["meeting_id", "asset_id"],
      },
    },
    handler: downloadBrandMomentPreviewTool,
  },
];
