import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { commands, commandSubmissions, operations, unresolvedExecutions } from "@/lib/db/schema/executor";
import { newId } from "@/lib/ids";
import { decide } from "./decide";
import type { EngineLease } from "./lease";
import { tickItem } from "./tick-item";

/** OP-2: overdue effects fail on the engine clock, independently of HTTP.
 * Failure is no execution proof and is NEVER permission to retry a join. */
export async function sweepDeadlines(owner: EngineLease): Promise<void> {
  const due = await db.select({ id: operations.id }).from(operations)
    .where(and(inArray(operations.state, ["planned", "in_flight"]), sql`${operations.effectDeadline} <= clock_timestamp()`)).limit(100);
  for (const row of due) await tickItem(owner, "operation-deadline", row.id, () => decide(owner, async d => {
    const [operation] = await d.tx.select().from(operations).where(eq(operations.id, row.id)).for("update");
    const stillDue = await d.tx.execute(sql`SELECT 1 FROM operations WHERE id = ${row.id}
      AND state IN ('planned', 'in_flight') AND effect_deadline <= clock_timestamp()`);
    if (!stillDue.length) return;
    await d.tx.update(operations).set({ state: "failed", failureReason: "effect_deadline_exceeded", settledAt: sql`clock_timestamp()` }).where(eq(operations.id, row.id));
    const intents = await d.tx.select().from(commands).where(eq(commands.operationId, row.id)).for("update");
    for (const command of intents) {
      const submissions = await d.tx.select().from(commandSubmissions).where(eq(commandSubmissions.commandId, command.id));
      // CMD-5 / CMD-6: missing the operation's effect is not a reversal of a
      // terminal command result. Lock above, predicate below; only these two
      // transitions are permitted by the frozen table at this boundary.
      if (command.state === "pending" && !submissions.length) {
        await d.tx.update(commands).set({ state: "failed", failureReason: "effect_deadline_exceeded", settledAt: sql`clock_timestamp()` })
          .where(and(eq(commands.id, command.id), eq(commands.state, "pending")));
      } else if (command.state === "submitted") {
        await d.tx.update(commands).set({ state: "uncertain", failureReason: "effect_deadline_exceeded" })
          .where(and(eq(commands.id, command.id), eq(commands.state, "submitted")));
      }
      if (submissions.length) {
        // Effect uncertainty is retained separately, including when the
        // provider accepted a request whose effect never arrived in time.
        const existing = await d.tx.select().from(unresolvedExecutions).where(eq(unresolvedExecutions.commandId, command.id)).limit(1);
        const unresolvedId = newId("unr");
        // ES-16: surfaced when opened; the reconciler (RN-8) may close it on evidence, time never does.
        if (!existing.length) await d.event("execution.unresolved_opened", { unresolvedId, commandId: command.id, kind: command.desiredEffect.kind,
          effectClass: command.effectClass, commandState: command.state === "submitted" ? "uncertain" : command.state },
          { tenantId: command.tenantId, clientId: command.clientId, interactionId: command.interactionId });
        if (!existing.length) await d.tx.insert(unresolvedExecutions).values({ id: unresolvedId, commandId: command.id,
          operationId: operation.id, interactionId: command.interactionId, resourceId: command.resourceId, effectClass: command.effectClass,
          chargeable: "no", submissions: submissions.map(s => ({ submissionId: s.id, knowledgeState: s.knowledgeState, dispatchedAt: s.dispatchedAt?.toISOString() ?? null })),
          knowledgeState: "execution-unknown", submittedAt: submissions[0].preSentAt });
      }
    }
    await d.event("operation.failed", { operationId: row.id, reason: "effect_deadline_exceeded" }, {
      tenantId: operation.tenantId, clientId: operation.clientId, interactionId: operation.interactionId });
  }));
}
