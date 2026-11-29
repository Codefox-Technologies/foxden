import "server-only";
import { withUntrustedNote } from "@codefox/shared/mcp/tool-kit.ts";
import { glossaryView, reviewSuggestion, termSources, type ReviewAction } from "./glossary-review";
import type { AcceptEdits } from "./glossary-learn";
import type { McpAuthCtx } from "./mcp-suite-token";
import type { McpToolResult, McpToolset } from "./mcp-server";
import { adminRefusal, callerAccess, errorResult, jsonResult, sessionOf } from "./mcp-kit";
import { recordActivity } from "./activity";
import { GLOSSARY_LIMITS, withMeetingTerms } from "./settings-handlers";

/**
 * The meeting glossary over MCP: read it (terms with where they were said,
 * and the suggestion queue the meeting scans fill), and accept or dismiss a
 * suggestion. The same service as the settings page (lib/glossary-review.ts),
 * so an agent cannot accept a term the page would refuse.
 */

async function getGlossaryTool(ctx: McpAuthCtx, args: Record<string, unknown>): Promise<McpToolResult> {
  const { admin } = await callerAccess(ctx);
  // `meeting_id` adds that meeting's own derived terms, as the meeting page's spelling pass reads them.
  const meetingId = typeof args.meeting_id === "string" && args.meeting_id.trim() ? args.meeting_id.trim() : null;
  const view = await withMeetingTerms({ ...sessionOf(ctx), role: admin ? "admin" : "member" }, await glossaryView(ctx.orgId, admin), meetingId);
  const term = typeof args.term === "string" ? args.term.trim().toLowerCase() : "";
  let sources: Awaited<ReturnType<typeof termSources>> | undefined;
  if (term) {
    const item =
      view.entries.find((e) => e.term.toLowerCase() === term) ??
      view.suggestions.find((s) => s.term.toLowerCase() === term);
    if (!item) {
      return errorResult(`"${args.term}" is not in the glossary${admin ? " or its suggestions" : ""}. Call get_glossary without term to list them.`);
    }
    sources = await termSources(ctx, [item.term, ...item.soundsLike]);
  }
  // Suggestions are model-written from meeting speech: mark them as such.
  const payload = {
    terms: view.entries,
    ...(admin
      ? {
          suggestions: view.suggestions.filter((s) => s.status === "pending"),
          dismissedSuggestions: view.suggestions.filter((s) => s.status === "dismissed").length,
          // What restore_glossary_suggestion takes.
          dismissed: view.suggestions.filter((s) => s.status === "dismissed").map((s) => ({ id: s.id, term: s.term })),
          meetingsWaitingToBeScanned: view.learning,
        }
      : {}),
    ai: view.ai.on ? "on" : view.ai.words,
    canEdit: admin,
    limits: GLOSSARY_LIMITS,
    ...(sources ? { sources } : {}),
  };
  return withUntrustedNote(jsonResult(payload));
}

function reviewTool(action: ReviewAction) {
  return async (ctx: McpAuthCtx, args: Record<string, unknown>): Promise<McpToolResult> => {
    const refusal = await adminRefusal(ctx, "review glossary suggestions");
    if (refusal) return errorResult(refusal);
    const id = typeof args.suggestion_id === "string" ? args.suggestion_id.trim() : "";
    if (!id) return errorResult("Pass suggestion_id, as get_glossary lists it.");
    const edits: AcceptEdits = {};
    if (action === "accept") {
      if (typeof args.term === "string") edits.term = args.term;
      if (Array.isArray(args.sounds_like)) {
        edits.soundsLike = args.sounds_like.filter((v): v is string => typeof v === "string");
      }
      if (typeof args.note === "string") edits.note = args.note;
    }
    const result = await reviewSuggestion(ctx.orgId, id, action, ctx.email, edits);
    if (!result.ok) {
      return errorResult(`${result.error}${result.status === 400 ? " Nothing was saved; fix it and call again." : ""}`);
    }
    // The settings page's own activity-log row (app/api/settings/glossary/suggestions/[id]).
    await recordActivity({ orgId: ctx.orgId, actorId: ctx.userId, action: "glossary.suggestion_reviewed", subjectType: "glossary_suggestion", subjectId: id });
    return jsonResult({
      suggestion: { id: result.suggestion.id, term: result.suggestion.term, status: result.suggestion.status },
      ...(action === "accept" ? { glossarySize: result.entries.length } : {}),
    });
  };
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
        "queue of terms the AI proposed from recent meetings, waiting for accept_glossary_suggestion " +
        "or dismiss_glossary_suggestion. Pass term to list the meetings it was said in (only those " +
        "you may open).",
      inputSchema: {
        type: "object",
        properties: {
          term: {
            type: "string",
            description: "A term or suggestion, as listed, to see which meetings it came from.",
          },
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
      name: "accept_glossary_suggestion",
      title: "Accept a glossary suggestion",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      description:
        "Add a proposed term to the meeting glossary (or its misheard forms to the existing term " +
        "it names), so notes spell it right and the transcript corrects it from now on. " +
        "Organization managers only. Optionally correct the term, its sounds-like forms or the note " +
        "first; the result is checked like a term typed on the settings page.",
      inputSchema: {
        type: "object",
        properties: {
          suggestion_id: { type: "string", description: "The suggestion's id, from get_glossary." },
          term: { type: "string", description: "The spelling to keep, when the proposed one is wrong." },
          sounds_like: {
            type: "array",
            items: { type: "string" },
            description: "The misheard forms to correct to the term, replacing the proposed list.",
          },
          note: { type: "string", description: "A short note on what the term is; empty for none." },
        },
        required: ["suggestion_id"],
      },
    },
    handler: reviewTool("accept"),
  },
  {
    def: {
      name: "dismiss_glossary_suggestion",
      title: "Dismiss a glossary suggestion",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Turn down a term the AI proposed for the meeting glossary. It leaves the queue and is " +
        "not proposed again; a manager can restore it from the settings page. Organization managers only.",
      inputSchema: {
        type: "object",
        properties: {
          suggestion_id: { type: "string", description: "The suggestion's id, from get_glossary." },
        },
        required: ["suggestion_id"],
      },
    },
    handler: reviewTool("dismiss"),
  },
  {
    def: {
      name: "restore_glossary_suggestion",
      title: "Restore a dismissed glossary suggestion",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      description:
        "Put a glossary suggestion that was dismissed back in the queue, so it can be accepted after all. " +
        "get_glossary → dismissed lists them with their ids. Organization managers only.",
      inputSchema: {
        type: "object",
        properties: {
          suggestion_id: { type: "string", description: "The dismissed suggestion's id." },
        },
        required: ["suggestion_id"],
      },
    },
    handler: reviewTool("restore"),
  },
];
