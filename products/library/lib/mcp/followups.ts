/**
 * Follow-up drafts over MCP (B5), through the functions a room's Activity tab uses
 * (lib/brain/followup/*), so an agent and the screen see and do the same:
 *
 * - `list_followups`: read. The drafts in the rooms the caller may see (their own, and rooms in spaces whose pages they
 *   may edit, as `room_activity`), each with its points and what each cites: the room item, the page and the version
 *   the room showed, and the quote.
 * - `draft_followup`: ask the brain for a draft now, for one question or for a reader. It writes a draft and nothing
 *   else; the one already waiting is answered instead of a second.
 *
 * **No tool sends one** (rule 1: one gate, at the door out). A person sends it from the room's Activity tab.
 */
import { getDb } from "@/lib/db/client";
import { OFF_WORDS } from "@/lib/brain/settings";
import { SKIP_WORDS, type SkipReason } from "@/lib/brain/followup/draft";
import { FOLLOWUPS_MAX, FollowupRefused, listFollowups, requestFollowup, type FollowupView } from "@/lib/brain/followup/outcome";
import { NotFoundError } from "@/lib/spaces/access";
import type { HelpRole } from "./refusals";
import { int, iso, json, KEY_REFUSED, keyDescription, keyOf, refuse, str, viewerOf, WRITE, type Tool } from "./answer";

const STATES = ["waiting", "sent", "discarded"] as const;

/** What the result says about sending, so a model learns it from the answer. */
const SENDING = "Vulpes never sends a draft. A person sends it from the room's Activity tab: an answer through the room, to the reader alone; a follow-up from their own mail.";

const viewOf = (f: FollowupView) => ({
  id: f.id,
  room: f.room,
  to: { invitee_id: f.to.inviteeId, name: f.to.name },
  trigger: f.trigger,
  // The reader's own words.
  question: f.question ? { id: f.question.id, body: f.question.body, answered_at: f.question.answeredAt ? iso(f.question.answeredAt) : null } : null,
  state: f.state,
  draft: f.draft,
  sent_text: f.body,
  sent_via: f.sentVia,
  points: f.points.map((p) => ({
    text: p.text,
    question_id: p.questionId,
    citations: p.citations.map((c) => ({ item_id: c.itemId, item: c.item, page_id: c.pageId, title: c.title, version: c.version, quote: c.quote })),
  })),
  answers: f.answers,
  created_at: iso(f.createdAt),
  decided_at: f.decidedAt ? iso(f.decidedAt) : null,
});

export const listFollowupsTool: Tool = {
  def: {
    name: "list_followups",
    title: "Read the follow-ups drafted in your rooms",
    description:
      "Read only. Replies the brain drafted for readers of the rooms you may see, newest first: whom each is for, the question it answers (if one), its text, and each point's citations (the room item, the page, the version the room showed and the quote). " +
      `state is ${STATES.join(", ")} (default waiting). No tool sends one: a person does, from the room.`,
    inputSchema: {
      type: "object",
      properties: {
        room: { type: "string", description: "A room's id (rom_...): only its drafts." },
        state: { type: "string", enum: [...STATES], description: "waiting (the default), sent or discarded." },
        limit: { type: "integer", minimum: 1, maximum: FOLLOWUPS_MAX, description: "How many (default 20)." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const limit = int(args.limit, "limit", { min: 1, max: FOLLOWUPS_MAX, fallback: 20 });
    if (typeof limit === "string") return refuse("invalid-argument", limit);
    const state = args.state === undefined ? "waiting" : STATES.find((s) => s === args.state);
    if (!state) return refuse("invalid-argument", `state is one of ${STATES.join(", ")}.`);
    const list = await listFollowups(getDb(), viewerOf(ctx), { roomId: str(args.room) || undefined, state, limit: limit as number });
    return json({ followups: list.map(viewOf), sending: SENDING });
  },
};

const WHO: Partial<Record<SkipReason, HelpRole>> = { "ai-off": "operator", "switched-off": "admins", "space-off": "space-managers", identity: "admins", narrowed: "space-managers" };

export const draftFollowupTool: Tool = {
  def: {
    name: "draft_followup",
    title: "Draft a follow-up for a room's reader",
    description:
      "Ask the brain to draft a reply now, from the room's own items as that reader was shown them: for one of their questions (question_id) or for the reader (invitee_id, list_followups and room_activity name them). " +
      "It answers the draft, or the one already waiting. It writes a draft only, seen by the room's people; a person sends it.",
    inputSchema: {
      type: "object",
      properties: {
        room: { type: "string", description: "The room's id (rom_...)." },
        question_id: { type: "string", description: "A reader's question in that room: draft its answer." },
        invitee_id: { type: "string", description: "A reader of that room: draft a follow-up on what they read." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["room", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    const roomId = str(args.room);
    const questionId = str(args.question_id) || undefined;
    const inviteeId = str(args.invitee_id) || undefined;
    if (!roomId) return refuse("invalid-argument", "Name the room (its id, rom_...).");
    if (!!questionId === !!inviteeId) return refuse("invalid-argument", "Send question_id or invitee_id: one of them.");
    const viewer = viewerOf(ctx);
    const db = getDb();
    try {
      const out = await requestFollowup(db, viewer, { roomId, questionId, inviteeId, slot: key });
      // A retry of the same key finds the draft its first call made.
      const id = out.status === "drafted" || out.status === "waiting" ? out.followupId : null;
      if (id || (out.status === "skipped" && out.why === "ran")) {
        const list = await listFollowups(db, viewer, { roomId, state: "waiting", limit: FOLLOWUPS_MAX });
        const found = id ? list.find((f) => f.id === id) : list.find((f) => (questionId ? f.question?.id === questionId : !f.question && f.to.inviteeId === inviteeId));
        if (found) return json({ followup: viewOf(found), waiting: out.status !== "drafted", sending: SENDING });
      }
      if (out.status === "skipped") {
        const words = out.why in OFF_WORDS ? OFF_WORDS[out.why as keyof typeof OFF_WORDS] : SKIP_WORDS[out.why as keyof typeof SKIP_WORDS];
        return refuse("refused", words, { reason: out.why }, { fix: null, who: WHO[out.why] ?? "you" });
      }
      if (out.status === "stopped") return refuse("refused", `The draft stopped: ${out.reason}. brain_runs (a manager's) says more.`, { reason: out.reason, run_id: out.runId }, { fix: null, who: out.reason === "limited" ? "admins" : "you" });
      return refuse("refused", "Nothing was drafted.", {}, { fix: null, who: "you" });
    } catch (e) {
      if (e instanceof NotFoundError) return refuse("not-found", "There is no room by that id that you may see: list_rooms lists them.");
      if (e instanceof FollowupRefused) return refuse("invalid-argument", e.message);
      throw e;
    }
  },
};
