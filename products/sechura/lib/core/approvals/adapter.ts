import { registerEffectAdapter } from "@/lib/automations/engine/adapters";
import type { EffectAdapter } from "@/lib/automations/contract";
import { approvalCorrelation, humansBehindRun, requestApproval } from "./approvals";

/**
 * Exactly once, in the node's checkpoint transaction, as the automation's service principal; the approval
 * row is unique per effect id. The output carries the approval as the run's `correlation`, so a later wait
 * waits on THIS approval. The people behind the run can never approve. On a private board's record the
 * request uses the policy version pinned when the automation was published; elsewhere the current one.
 */
const adapter: EffectAdapter<"request_approval"> = {
  kinds: ["request_approval"],
  guarantee: "exactly_once",
  async execute(ctx, action) {
    const recordId = ctx.subject.item?.kind === "record" ? ctx.subject.item.id : ctx.subject.recordId;
    if (!recordId) return { state: "failed", error: "This automation's trigger has no record to request approval on.", retryable: false };
    const r = await requestApproval(ctx.tx, ctx.actor, {
      recordId, policy: action.policy, requesterIds: await humansBehindRun(ctx.tx, ctx.runId), run: { runId: ctx.runId, effectId: ctx.effectId },
      pinnedVersion: action.policyVersion,
    });
    return { state: "succeeded", output: { approvalId: r.approvalId, correlation: approvalCorrelation(r.approvalId) } };
  },
};

export function registerApprovalAdapter(): void {
  registerEffectAdapter(adapter as unknown as EffectAdapter);
}
