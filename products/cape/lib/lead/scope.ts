import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { clients } from "@/lib/db/schema/scope";
import { monitorSessions } from "@/lib/db/schema/supervision";
import { canLead } from "@/lib/auth/roles";

/**
 * Who may monitor which call. It must run again IN THE SAME DECISION as every transfer, consult step, hand-over, hold
 * cap, recording pause and the lead's deactivation (`recheckSupervisions`): a security change applies to every
 * monitoring session at the moment it commits.
 */
type MonitorDenial = "not_lead" | "deactivated" | "tenant" | "no_lead";
export type MonitorCheck = { ok: true; notice: "always" | "silent-listen-allowed" } | { ok: false; reason: MonitorDenial };

export async function canMonitor(q: DbOrTx, leadUserId: string, interaction: { tenantId: string; clientId: string },
  monitorSessionId?: string | null): Promise<MonitorCheck> {
  const [lead] = await q.select({ role: users.role, teamLead: users.teamLead, deactivatedAt: users.deactivatedAt }).from(users)
    .where(eq(users.id, leadUserId));
  if (!lead) return { ok: false, reason: "no_lead" };
  if (lead.deactivatedAt) return { ok: false, reason: "deactivated" };
  if (!canLead(lead)) return { ok: false, reason: "not_lead" };
  if (monitorSessionId) {
    const [session] = await q.select({ tenantId: monitorSessions.tenantId }).from(monitorSessions).where(eq(monitorSessions.id, monitorSessionId));
    if (!session || session.tenantId !== interaction.tenantId) return { ok: false, reason: "tenant" };
  }
  const [client] = await q.select({ tenantId: clients.tenantId, notice: clients.monitoringNotice }).from(clients).where(eq(clients.id, interaction.clientId));
  if (!client || client.tenantId !== interaction.tenantId) return { ok: false, reason: "tenant" };
  return { ok: true, notice: client.notice === "silent-listen-allowed" ? "silent-listen-allowed" : "always" };
}
