import { revertSession } from "@/lib/ai-sessions/revert";
import { ROOM_REVERT_WORDS } from "@/lib/rooms/prepared-revert";
import { RENDITION_REVERT_WORDS } from "@/lib/pages/renditions";
import { INSTRUCTIONS_REVERT_WORDS } from "@/lib/templates/starters";
import { RETRYABLE, REVERT_WORDS, sessionHref } from "@/lib/ai-sessions/words";
import { appUrl, json, KEY_REFUSED, keyDescription, keyOf, pageUrl, refuse, str, viewerOf, type Tool } from "./answer";

/**
 * `revert_ai_session` (design §6.4, §12): WS5's `revertSession`, under the caller's own
 * rights, the same function the session's page and History run. It undoes everything one AI session wrote:
 * a page nobody touched since goes back to how it was, a page someone changed since has the session's
 * changes taken out three ways, and one changed in the same place is left for a person, listed with the
 * versions to compare. Nothing is forced. A page the caller cannot read is never touched or named.
 */
export const revertAiSessionTool: Tool = {
  def: {
    name: "revert_ai_session",
    title: "Revert an AI session",
    description:
      "Undo everything one AI session wrote, in one action, with your own rights: each page goes back to how it was before the session, or, where someone has written since, " +
      "has only the session's changes taken out; a page changed since in the same place is left as it is for a person, with the two versions to compare. Pages the session made go to the trash. " +
      "Its open proposals are withdrawn once every page is done. A room it prepared (prepare_room) and nobody published or changed since goes back as it was, or is deleted if it made it. " +
      "A file it marked a rendition (mark_rendition) goes back to how it was marked, unless someone marked it since. " +
      "A space type whose instructions for agents it set (add_starter_templates, space_types) goes back to what it followed before, unless someone chose them since. " +
      "session_id is what save_page and page_history name. dry_run says what would happen to each page and room and changes nothing. " +
      "A call works through a limited number of pages: while carry_on is true, call again with the same idempotency_key to go on; a retry applies nothing twice.",
    inputSchema: {
      type: "object",
      properties: {
        session_id: { type: "string", description: "The AI session (save_page's or page_history's session_id)." },
        dry_run: { type: "boolean", description: "Say what a revert would do to each page, and change nothing." },
        idempotency_key: { type: "string", description: `${keyDescription} Send the same one to carry on.` },
      },
      required: ["session_id", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (args.dry_run !== undefined && typeof args.dry_run !== "boolean") return refuse("invalid-argument", "dry_run is true or false.");
    const dryRun = args.dry_run === true;
    const answer = await revertSession({ ...viewerOf(ctx), kind: ctx.user.kind }, { sessionId: str(args.session_id), idempotencyKey: key, dryRun });
    if (!answer.ok) return refuse(answer.reason, answer.message);
    const tense = dryRun ? "would" : "did";
    return json({
      session_id: answer.sessionId,
      dry_run: answer.dryRun,
      pages: answer.pages.map((p) => ({
        page_id: p.pageId,
        title: p.title,
        kind: p.kind,
        outcome: p.outcome,
        message: REVERT_WORDS[p.outcome][tense],
        version: p.version,
        ...(p.detail.before !== undefined ? { back_to: p.detail.before } : {}),
        ...(p.detail.compare ? { compare: p.detail.compare } : {}),
        ...(RETRYABLE.has(p.outcome) ? { retryable: true } : {}),
        url: pageUrl(p.pageId),
      })),
      rooms: answer.rooms.map((r) => ({ room_id: r.roomId, name: r.name, outcome: r.outcome, message: ROOM_REVERT_WORDS[r.outcome][tense], url: appUrl(`/rooms/${r.roomId}`) })),
      ...(answer.renditions.length
        ? { renditions: answer.renditions.map((r) => ({ page_id: r.pageId, title: r.title, outcome: r.outcome, rendition_of: r.renditionOf, message: RENDITION_REVERT_WORDS[r.outcome][tense] })) }
        : {}),
      ...(answer.spaceTypes.length
        ? { space_types: answer.spaceTypes.map((t) => ({ key: t.key, plural: t.plural, outcome: t.outcome, message: INSTRUCTIONS_REVERT_WORDS[t.outcome][tense] })) }
        : {}),
      carry_on: answer.carryOn,
      proposals_withdrawn: answer.proposalsWithdrawn,
      url: appUrl(sessionHref(answer.sessionId)),
      ...(answer.carryOn ? { message: "More pages remain: call again with the same idempotency_key to carry on." } : {}),
    });
  },
};
