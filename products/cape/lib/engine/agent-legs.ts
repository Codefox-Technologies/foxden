import { and, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { admissions, interactions } from "@/lib/db/schema/engine";
import { driverConfig } from "@/lib/driver/config";
import type { ProviderReads } from "@/lib/driver/types";
import { lockExecutorLease, type ExecutorLease } from "@/lib/executor/lease";
import { decide } from "./decide";
import type { EngineLease } from "./lease";
import { onOutboundAgentLeft } from "./outbound";
import { agentJoinedSql, onAgentLeft } from "./reattach";
import { tickItem } from "./tick-item";

/**
 * Full review I-2: an agent's leg is read after her join. Telnyx and Twilio post a participant's leave
 * ONCE, and on Telnyx a browser leg posts no call-status at all, so a dead browser (a sleeping laptop, a crashed tab, a
 * dropped network) whose one `participant-leave` was lost left the caller in a room with nobody, in silence, until
 * they hung up or the leg's 4 h limit: nothing ran `onAgentLeft`, and her console, the thing that died, could not say.
 *
 * So each agent leg confirmed in a live call's room is read, beside the tick like the supervisor reads:
 *  - while she is admitted, every `STALE_READ_MS` once her console has gone quiet (no status poll for
 *    `QUIET_SECONDS`; a busy console polls every 5 s, and a line-down note clears its heartbeat), and every
 *    `STEADY_READ_MS` otherwise — her browser may have lost the call while its tab lives on;
 *  - while she is withdrawn but not yet confirmed out of the room (`departingAgentSql`, review C0 A1), every
 *    `STALE_READ_MS`, so a lost leave never keeps the next agent out of the room.
 * A participant read gone (the provider's 404, or Telnyx's `completed`) is her leave, recorded as
 * `agent.left_by_read`, and an admitted agent's is applied through `onAgentLeft` — the hold, the rescue visit, the
 * re-attach window — exactly as her `member.left` would have been. A read that finds her proves nothing new.
 */
export const QUIET_SECONDS = 15;
export const STALE_READ_MS = 5_000, STEADY_READ_MS = 30_000;
const readAt = new Map<string, number>();

export async function readAgentLegs(engine: EngineLease, executor: ExecutorLease, reads: Pick<ProviderReads, "fetchParticipant">,
  opts: { stopped?: () => boolean; everyTime?: boolean } = {}): Promise<number> {
  type Row = { admission_id: string; admitted: boolean; leg_id: string; interaction_id: string; scope: string; call_sid: string; conference_sid: string; quiet: boolean };
  let due: Row[] = [];
  const listed = await tickItem(engine, "agent-leg-read-pass", "due", async () => { due = await db.execute<Row>(sql`
    SELECT a.id AS admission_id, a.state = 'admitted' AS admitted, l.id AS leg_id, a.interaction_id, lb.provider_scope AS scope,
      lb.provider_id AS call_sid, rb.provider_id AS conference_sid,
      (s.last_heartbeat_at IS NULL OR s.last_heartbeat_at < clock_timestamp() - ${QUIET_SECONDS} * interval '1 second') AS quiet
    FROM admissions a
    JOIN legs l ON l.id = a.leg_id AND l.state <> 'ended'
    JOIN interactions i ON i.id = a.interaction_id AND i.state = 'live'
    JOIN adapter_bindings lb ON lb.our_kind = 'leg' AND lb.our_id = l.id AND lb.driver = ${driverConfig().id}
    JOIN adapter_bindings rb ON rb.our_kind = 'media_session' AND rb.our_id = a.media_session_id AND rb.driver = ${driverConfig().id}
    LEFT JOIN agent_sessions s ON s.id = l.agent_session_id
    WHERE a.role = 'agent' AND ${agentJoinedSql(sql`l.id`, sql`a.operation_id`)}
      AND NOT EXISTS (SELECT 1 FROM observations o WHERE o.leg_id = l.id AND o.type = 'member.left' AND o.applied_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = a.interaction_id AND e.type = 'agent.left_by_read' AND e.payload->>'legId' = l.id)
    ORDER BY a.created_at LIMIT 100`); });
  if (!listed) return 0;
  const now = Date.now();
  let looked = 0;
  for (const row of due) {
    if (opts.stopped?.()) break;
    const every = !row.admitted || row.quiet ? STALE_READ_MS : STEADY_READ_MS;
    if (!opts.everyTime && now - (readAt.get(row.admission_id) ?? 0) < every) continue;
    readAt.set(row.admission_id, now);
    await tickItem(engine, "agent-leg-read", row.admission_id, async () => {
      const p = await reads.fetchParticipant(row.scope, row.conference_sid, row.call_sid);
      looked++;
      if (p) return;
      await decide(engine, async d => {
        await lockExecutorLease(d.tx, executor);
        const [admission] = await d.tx.select().from(admissions).where(eq(admissions.id, row.admission_id)).for("update");
        const [interaction] = await d.tx.select().from(interactions).where(and(eq(interactions.id, row.interaction_id), eq(interactions.state, "live")));
        if (!admission || !interaction) return;
        // A leave applied meanwhile has done all of this already.
        const [left] = await d.tx.execute(sql`SELECT 1 FROM observations WHERE leg_id = ${row.leg_id} AND type = 'member.left' AND applied_at IS NOT NULL
          UNION ALL SELECT 1 FROM call_events WHERE interaction_id = ${row.interaction_id} AND type = 'agent.left_by_read' AND payload->>'legId' = ${row.leg_id}`);
        if (left) return;
        const scope = { tenantId: interaction.tenantId, clientId: interaction.clientId, interactionId: interaction.id };
        await d.event("agent.left_by_read", { legId: row.leg_id, admissionId: admission.id, admitted: admission.state === "admitted", read: "participant_absent" }, scope);
        if (admission.state !== "admitted") return;
        await onAgentLeft(d, { id: null, admissionId: admission.id, legId: row.leg_id }, scope);
        await onOutboundAgentLeft(d, scope, null);
      });
    });
  }
  for (const [id, at] of readAt) if (now - at > 5 * 60_000) readAt.delete(id);
  return looked;
}
