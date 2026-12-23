import "server-only";
import { withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { glossaryView, reviewSuggestion } from "./glossary-review";
import type { AcceptEdits } from "./glossary-learn";
import type { McpAuthCtx } from "./mcp-suite-token";
import type { McpToolResult, McpToolset } from "./mcp-server";
import { adminRefusal, callerAccess, errorResult, jsonResult, sessionOf } from "./mcp-kit";
import { recordActivity } from "./activity";
import { GLOSSARY_LIMITS, withMeetingTerms } from "./settings-handlers";

/** The same service as the settings page, so an agent cannot accept a term the page would refuse. */

async function getGlossaryTool(ctx: McpAuthCtx, args: Record<string, unknown>): Promise<McpToolResult> {
  const { admin } = await callerAccess(ctx);
  const meetingId = typeof args.meeting_id === "string" && args.meeting_id.trim() ? args.meeting_id.trim() : null;
  const view = await withMeetingTerms({ ...sessionOf(ctx), role: admin ? "admin" : "member" }, await glossaryView(ctx.orgId, admin), meetingId);
  // Written by a model from meeting speech: marked as untrusted.
  const payload = {
    terms: view.entries,
    ...(admin
      ? {
          suggestions: view.suggestions,
          meetingsWaitingToBeScanned: view.learning,
        }
      : {}),
    ai: view.ai.on ? "on" : view.ai.words,
    canEdit: admin,
    limits: GLOSSARY_LIMITS,
  };
  return withUntrustedNote(jsonResult(payload));
}

async function reviewTool(ctx: McpAuthCtx, args: Record<string, unknown>): Promise<McpToolResult> {
  const refusal = await adminRefusal(ctx, "review glossary suggestions");
  if (refusal) return errorResult(refusal);
  const action = args.action;
  if (action !== "accept" && action !== "dismiss") return errorResult('action must be "accept" or "dismiss". Nothing was changed.');
  const id = typeof args.suggestion_id === "string" ? args.suggestion_id.trim() : "";
  if (!id) return errorResult("Pass suggestion_id, as get_glossary lists it.");
  const edits: AcceptEdits = {};
  if (action === "accept") {
    if (typeof args.term === "string") edits.term = args.term;
    if (Array.isArray(args.sounds_like)) edits.soundsLike = args.sounds_like.filter((v): v is string => typeof v === "string");
    if (typeof args.note === "string") edits.note = args.note;
  }
  const result = await reviewSuggestion(ctx.orgId, id, action, ctx.email, edits);
  if (!result.ok) {
    return errorResult(`${result.error}${result.status === 400 ? " Nothing was saved; fix it and call again." : ""}`);
  }
  // The same activity-log row as the settings page.
  await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "glossary.suggestion_reviewed", subjectType: "glossary_suggestion", subjectId: id });
  return jsonResult({
    suggestion: { id: result.suggestion.id, term: result.suggestion.term, status: result.suggestion.status },
    ...(action === "accept" ? { glossarySize: result.entries.length } : {}),
  });
}

export const glossaryToolset: McpToolset = [
  {
    def: {
      name: "get_glossary",
      title: "Get the meeting glossary",
      annotations: { readOnlyHint: true, openWorldHint: false },
      description:
        "Read the organization's meeting glossary: each name or term, the misheard forms it is " +
        "corrected from, and how often and how recently meetings said it. For a manager, also the " +
        "queue of terms the AI proposed from recent meetings, waiting for review_glossary_suggestion.",
      inputSchema: {
        type: "object",
        properties: {
          meeting_id: {
            type: "string",
            description: "A meeting id: also list that meeting's own derived terms (its people and the company name).",
          },
        },
      },
    },
    handler: getGlossaryTool,
  },
  {
    def: {
      name: "review_glossary_suggestion",
      title: "Review a glossary suggestion",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Decide a term the AI proposed for the meeting glossary. action 'accept' adds it (or its misheard " +
        "forms to the existing term it names), so notes spell it right and the transcript corrects it from " +
        "now on, with the term, its forms or the note corrected first if you send them; 'dismiss' turns it " +
        "down, and it is not proposed again. Managers only.",
      inputSchema: {
        type: "object",
        properties: {
          suggestion_id: { type: "string", description: "The suggestion's id, from get_glossary." },
          action: { type: "string", enum: ["accept", "dismiss"], description: "accept: add it to the glossary; dismiss: turn it down" },
          term: { type: "string", description: "With accept: the spelling to keep, when the proposed one is wrong." },
          sounds_like: {
            type: "array",
            items: { type: "string" },
            description: "With accept: the misheard forms to correct to the term, replacing the proposed list.",
          },
          note: { type: "string", description: "With accept: a short note on what the term is; empty for none." },
        },
        required: ["suggestion_id", "action"],
      },
    },
    handler: reviewTool,
  },
];
