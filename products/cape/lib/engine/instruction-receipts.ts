import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { observationInbox, rawPayloads } from "@/lib/db/schema/observations";
import { decide } from "./decide";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";

// Twice the provider's 15s instruction-request ceiling, not a retry allowance.
// Skip locked decision/outcome commits. A stalled token spend may outlive this
// grace; its later outcome commit must refuse the disposed receipt.
export const INSTRUCTION_RECEIPT_GRACE_MS = 30_000;
export async function sweepInstructionReceipts(owner: EngineLease) {
  const stale = sql`${observationInbox.receivedAt} + ${INSTRUCTION_RECEIPT_GRACE_MS} * interval '1 millisecond' < clock_timestamp()`;
  const orphan = sql`NOT EXISTS (SELECT 1 FROM observations WHERE inbox_id = ${observationInbox.id})`;
  const rows = await db.select({ id: observationInbox.id }).from(observationInbox).where(and(eq(observationInbox.state, "pending"),
    sql`${observationInbox.eventType} IN ('instruction-request:incoming', 'instruction-request:dial-action', 'instruction-request:agent-join', 'instruction-request:menu')`, stale, orphan)).limit(100);
  for (const row of rows) await tickItem(owner, "instruction-receipt", String(row.id), () => decide(owner, async d => {
    const [receipt] = await d.tx.select().from(observationInbox).where(and(eq(observationInbox.id, row.id), eq(observationInbox.state, "pending"), stale, orphan)).for("update", { skipLocked: true });
    if (!receipt) return;
    const disposition = { state: "refused", reason: "abandoned_instruction_request" };
    await d.tx.update(observationInbox).set({ state: "refused", appliedAt: null }).where(eq(observationInbox.id, row.id));
    await d.tx.update(rawPayloads).set({ body: sql`${rawPayloads.body} || ${JSON.stringify({ disposition })}::jsonb` }).where(eq(rawPayloads.id, receipt.rawPayloadRef));
    await d.event("instruction.receipt_refused", { inboxId: String(row.id), reason: disposition.reason });
  }));
}
