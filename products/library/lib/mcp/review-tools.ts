/**
 * What waits for review, over MCP (product owner: everything a screen does, a tool does): turning a
 * suggestion down (`decline_proposal`), its proposer taking it back (`withdraw_proposal`) and turning a proposed page
 * down (`decline_proposed_page`). Each runs the function its screen runs (lib/proposals/accept.ts `decideChanges`,
 * lib/proposals/write.ts `withdrawProposal`, lib/proposals/new-page.ts `declinePageProposal`), which decides the right
 * again under the page's lock.
 *
 * Accepting has no tool, on purpose: where AI only proposes, a suggestion or a proposed page waits for a person, and
 * that review is the person's look at what an AI wrote before it lands. A tool that accepted would let the AI land its
 * own writes, so accepting a suggestion's changes, a proposed page, or anything on Waiting for you is done on screen.
 * Turning one down widens nothing, so it has a tool, for a person's own connection: an agent identity never reviews.
 */
import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { pages, proposalChanges, proposals } from "@/lib/db/schema";
import { decideChanges, type Decision } from "@/lib/proposals/accept";
import { declinePageProposal } from "@/lib/proposals/new-page";
import { withdrawProposal } from "@/lib/proposals/write";
import type { McpCtx } from "./auth";
import { actorOf, refuse, str, viewerOf, type Tool } from "./answer";
import { CHANGE, DESTROY, firstWrong, keyedTool, PERSON_ONLY, personalSpaceOf, want } from "./kit";

const PROPOSAL_ARG = { type: "string", description: "The suggestion's id (prp_...), as read_page's include_proposals and list_waiting give it." } as const;

/** The space a suggestion's page is in (its receipt's place); the screen's function decides who may open it. */
async function proposalSpace(ctx: McpCtx, args: Record<string, unknown>) {
  const [row] = await getDb()
    .select({ spaceId: pages.spaceId })
    .from(proposals)
    .innerJoin(pages, eq(pages.id, proposals.pageId))
    .where(and(eq(proposals.organisationId, ctx.user.organisationId), eq(proposals.id, str(args.proposal_id))));
  return row ? row.spaceId : refuse("not-found", "There is no suggestion with that id that you can open.");
}

const declineProposalTool = keyedTool({
  name: "decline_proposal",
  title: "Turn down a suggestion, or some of its changes",
  description:
    "As a suggestion's review (§6.7), for someone who can edit its page: turn down the changes named (changes: their numbers, as read_page's include_proposals gives them, with the hash beside each so a change revised since you read it is refused), or every change still waiting (all true). " +
    "Nothing turned down reaches the page. Accepting is a person's, on screen: a suggestion waits so a person looks at it before it lands. An agent identity never reviews.",
  properties: {
    proposal_id: PROPOSAL_ARG,
    changes: {
      type: "array",
      description: "The changes to turn down: each { number, hash? }.",
      items: { type: "object", properties: { number: { type: "number" }, hash: { type: "string" } }, required: ["number"] },
    },
    all: { type: "boolean", description: "true turns down every change still waiting: the whole suggestion." },
  },
  required: ["proposal_id"],
  annotations: CHANGE,
  check: (a) => {
    const wrong = firstWrong(want.str(a, "proposal_id", true), want.bool(a, "all"));
    if (wrong) return wrong;
    if ((a.all === true) === (a.changes !== undefined)) return "Send changes, or all true: one of them.";
    if (a.changes !== undefined) {
      if (!Array.isArray(a.changes) || !a.changes.length || a.changes.length > 1000) return "changes is a list of { number } (1 to 1000).";
      for (const c of a.changes as Array<Record<string, unknown>>) {
        if (!c || typeof c.number !== "number" || !Number.isInteger(c.number) || c.number < 1) return "Each change has its number, as read_page's include_proposals gives it.";
        if (c.hash !== undefined && typeof c.hash !== "string") return "A change's hash is the text read_page gave beside it.";
      }
    }
    return null;
  },
  where: async (ctx, a) => (ctx.user.kind === "agent" ? PERSON_ONLY("Reviewing a suggestion") : proposalSpace(ctx, a)),
  run: async (ctx, a) => {
    const proposalId = str(a.proposal_id);
    const base = { actor: actorOf(ctx), organisationId: ctx.user.organisationId, proposalId };
    let r;
    if (a.all === true) r = await decideChanges({ ...base, all: "reject" }, getDb());
    else {
      // A change sent without its hash is decided as it reads now: the hash the review would have shown.
      const stored = new Map(
        (await getDb().select({ number: proposalChanges.number, hash: proposalChanges.hash }).from(proposalChanges).where(and(eq(proposalChanges.organisationId, ctx.user.organisationId), eq(proposalChanges.proposalId, proposalId)))).map((c) => [c.number, c.hash]),
      );
      const decisions: Decision[] = (a.changes as Array<{ number: number; hash?: string }>).map((c) => ({ number: c.number, hash: c.hash ?? stored.get(c.number) ?? "", decision: "reject" }));
      r = await decideChanges({ ...base, decisions }, getDb());
    }
    if (!r.ok) {
      const extra = r.reason === "revised" ? { changes: r.changes } : {};
      return refuse(r.reason === "not-found" ? "not-found" : r.reason === "forbidden" ? "forbidden" : r.reason === "revised" ? "revised" : r.reason === "closed" ? "closed" : "refused", r.message, extra);
    }
    return { proposal_id: proposalId, status: r.status, message: r.replayed ? "That was already decided." : "Turned down." };
  },
  fallback: "Could not turn those changes down.",
});

const withdrawProposalTool = keyedTool({
  name: "withdraw_proposal",
  title: "Withdraw a suggestion you made",
  description: "As a suggestion's Withdraw: its proposer takes it back while it is still open; nothing it said reaches the page. Only the person or agent who made it. Use it for a suggestion you no longer stand by.",
  properties: { proposal_id: PROPOSAL_ARG },
  required: ["proposal_id"],
  annotations: DESTROY,
  check: (a) => want.str(a, "proposal_id", true),
  where: (ctx, a) => proposalSpace(ctx, a),
  run: async (ctx, a) => {
    const r = await withdrawProposal({ actor: actorOf(ctx), organisationId: ctx.user.organisationId, proposalId: str(a.proposal_id) }, getDb());
    if (!r.ok) return refuse(r.reason === "not-found" ? "not-found" : r.reason === "forbidden" ? "forbidden" : "refused", r.message);
    return { proposal_id: str(a.proposal_id), withdrawn: true, message: "Suggestion withdrawn." };
  },
  fallback: "Could not withdraw the suggestion.",
});

const declineProposedPageTool = keyedTool({
  name: "decline_proposed_page",
  title: "Decline a proposed page",
  description:
    "As a proposed page's review (0060), for a person who can edit its space: decline it, and nothing is added to the space. list_waiting lists the pages proposed (kind page). Accepting is a person's, on screen. An agent identity never reviews.",
  properties: { proposal_id: { type: "string", description: "The proposed page's id, as list_waiting gives it." } },
  required: ["proposal_id"],
  annotations: CHANGE,
  check: (a) => want.str(a, "proposal_id", true),
  where: async (ctx) => (ctx.user.kind === "agent" ? PERSON_ONLY("Reviewing a proposed page") : personalSpaceOf(ctx)),
  run: async (ctx, a) => {
    const r = await declinePageProposal({ viewer: viewerOf(ctx), proposalId: str(a.proposal_id) }, getDb());
    if (!r.ok) return refuse(r.reason === "not-found" ? "not-found" : r.reason === "forbidden" ? "forbidden" : "closed", r.message);
    return { proposal_id: str(a.proposal_id), status: r.status, message: "Declined: nothing was added to the space." };
  },
  fallback: "Could not decline the page.",
});

export const reviewTools: Tool[] = [declineProposalTool, withdrawProposalTool, declineProposedPageTool];
