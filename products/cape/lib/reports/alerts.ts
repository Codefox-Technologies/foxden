import { sql } from "drizzle-orm";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import type { AlertSink } from "./project";

/**
 * The Reports projector's one way to the engine lease (review 4a I3). It used
 * to run each call and slot through `tickItem`, whose every failure is a
 * decision under the lease row lock — so a derivation bug that hit every call
 * meant hundreds of lease-serialised decisions every 2 s beside call routing.
 * Now `projectReports` hands its not-yet-alerted failures here at most once a
 * minute, and this raises them in ONE decision: `alert.raised{kind:
 * report_projection_failed}` per named item (a call's alert carries the
 * call's scope), and one `report_projection_failing` with the count of the
 * rest. Each item is alerted once; a quarantine or a retry is the operator's
 * answer (`scripts/reports-projector.ts`).
 */
export function projectorAlerts(owner: EngineLease): AlertSink {
  return async (alerts, more) => {
    await decide(owner, async d => {
      for (const a of alerts) {
        const [call] = a.interactionId ? await d.tx.execute<{ tenant_id: string; client_id: string }>(sql`
          SELECT tenant_id, client_id FROM interactions WHERE id = ${a.interactionId}`) : [];
        await d.event("alert.raised", { kind: "report_projection_failed", sweep: "report-projector", item: a.kind, itemId: a.item,
          reason: a.reason, attempts: a.attempts }, call ? { tenantId: call.tenant_id, clientId: call.client_id, interactionId: a.interactionId! } : undefined);
      }
      if (more > 0) await d.event("alert.raised", { kind: "report_projection_failing", sweep: "report-projector", more,
        named: alerts.map(a => a.item) });
    });
  };
}
