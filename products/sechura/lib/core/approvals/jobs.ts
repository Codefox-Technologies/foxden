import { registerWriteHook } from "@/lib/core/records/hooks";
import { withCommandTx } from "@/lib/db/tx";
import { approvalWriteHook, runApprovalTimer } from "./approvals";

/** A no-op once the approval is resolved. */
export async function runApprovalTimerJob(payload: Record<string, unknown>): Promise<void> {
  const what = String(payload.what);
  if (what !== "remind" && what !== "escalate" && what !== "timeout") return;
  await withCommandTx((tx) => runApprovalTimer(tx, String(payload.approvalId), what));
}

export function registerApprovalHooks(): void {
  const g = globalThis as unknown as { __sechuraApprovalHook?: () => void };
  g.__sechuraApprovalHook ??= registerWriteHook(approvalWriteHook);
}
