import { z } from "zod/v4";
import type { Actor } from "@/lib/access/actor";
import { ApiError } from "@/lib/api/errors";
import { apiRead } from "@/lib/api/operations";
import { issuesText } from "@/lib/api/schemas";
import { withCommandTx } from "@/lib/db/tx";
import { tool, type WorkToolset } from "@/lib/mcp/define";
import { decide } from "./approvals";
import { getApproval, listMyApprovals } from "./read";

/**
 * An approval on a record the credential can't read is not_found. A machine votes only as an agent named
 * in the policy's `agentVoters`.
 */
const id = z.string().uuid();
export const ListApprovalsInput = z.object({
  approval: id.optional().describe("One approval's detail (steps, approvers, votes, the generation to decide on)."),
  limit: z.number().int().min(1).max(200).optional().describe("Maximum number of approvals to return."),
}).strict();
export const DecideApprovalInput = z.object({
  approval: id.describe("The approval's id."),
  generation: z.number().int().min(1).describe("The generation you reviewed (from list_approvals). A decision on an older generation is refused."),
  decision: z.enum(["approve", "reject", "comment"]).describe("Cast a vote or leave a comment without voting."),
  comment: z.string().max(4000).optional().describe("Text to attach to the decision or post as a comment."),
}).strict();

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new ApiError(422, "validation", issuesText(r.error));
  return r.data;
}

export async function listApprovalsOp(actor: Actor, raw: unknown) {
  const p = parse(ListApprovalsInput, raw);
  if (p.approval) return apiRead((tx) => getApproval(tx, actor, p.approval!));
  return apiRead(async (tx) => ({ approvals: await listMyApprovals(tx, actor, { limit: p.limit }) }));
}

export async function decideApprovalOp(actor: Actor, raw: unknown) {
  const p = parse(DecideApprovalInput, raw);
  const r = await withCommandTx((tx) => decide(tx, actor, { approvalId: p.approval, generation: p.generation, decision: p.decision, comment: p.comment }));
  if (r.status === "stale") return { ...r, message: "The record changed: this is now generation " + r.generation + ". Review it again (list_approvals) and decide on that generation." };
  return r;
}

export const APPROVAL_TOOLS: WorkToolset = [
  tool({
    name: "list_approvals", title: "List approvals", scope: "read",
    description: "Approvals waiting on your decision and the ones you requested. Pass `approval` for one approval's " +
      "steps, approvers, votes and the current generation (what you approve is bound to it).",
  }, ListApprovalsInput, listApprovalsOp),
  tool({
    name: "decide_approval", title: "Decide an approval", scope: "readwrite", idempotent: false,
    description: "Approve, reject or comment on an approval you're asked on, naming the generation you reviewed. Over a machine " +
      "connection only an agent named as an approver in the policy may vote.",
  }, DecideApprovalInput, decideApprovalOp),
];
