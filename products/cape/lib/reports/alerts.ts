import { sql } from "drizzle-orm";
import { decide } from "@/lib/engine/decide";
import type { EngineLease } from "@/lib/engine/lease";
import type { AlertSink } from "./project";

/**
 * One decision, at most once a minute: a derivation bug that hits every call must not become hundreds of
 * lease-serialised decisions beside call routing.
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
