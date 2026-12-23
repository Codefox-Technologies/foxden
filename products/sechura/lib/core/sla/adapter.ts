import type { EffectAdapter, EffectOutcome } from "@/lib/automations/contract";
import { isDomainError } from "../errors";
import { applySlaOp, type SlaOp } from "./clock";

/**
 * In the run's transaction, so exactly once. The automation's service principal acts on the for_each item
 * when it is a record, else the trigger record, and its write access is re-checked by the command.
 */
const OPS = { start_sla: "start", pause_sla: "pause", resume_sla: "resume", stop_sla: "stop" } as const satisfies Record<string, SlaOp>;

export const slaEffectAdapter: EffectAdapter<"start_sla" | "pause_sla" | "resume_sla" | "stop_sla"> = {
  kinds: ["start_sla", "pause_sla", "resume_sla", "stop_sla"],
  guarantee: "exactly_once",
  async execute(ctx, action): Promise<EffectOutcome> {
    const op = OPS[action.kind];
    const recordId = ctx.subject.item?.kind === "record" ? ctx.subject.item.id : ctx.subject.recordId;
    if (!recordId) return { state: "failed", error: "no_record", retryable: false };
    try {
      const r = await applySlaOp(
        { tx: ctx.tx, actor: ctx.actor, cause: "automation", causeRef: `run:${ctx.runId}` },
        { recordId, policy: action.policy, op, reason: `automation run ${ctx.runId}` },
      );
      return { state: "succeeded", output: r };
    } catch (e) {
      if (isDomainError(e) && e.code !== "version_conflict") return { state: "failed", error: e.code, retryable: false };
      throw e;
    }
  },
};
