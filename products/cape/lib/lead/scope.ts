import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { clients } from "@/lib/db/schema/scope";
import { monitorSessions } from "@/lib/db/schema/supervision";
import { canLead } from "@/lib/auth/roles";

/**
 * Who may monitor which call (plan 04 Phase 4 "Scope recheck", §5 risk 3; `02` CV-3: a security change applies to every
 * monitoring session AT THE MOMENT IT COMMITS). One predicate, `canMonitor`, run at the start of a supervision, at its
 * join and its fence, and again IN THE SAME DECISION as every transfer, consult step, hand-over, external transfer, hold
 * cap, recording pause and the lead's deactivation (`recheckSupervisions` in `lib/engine/supervise.ts`). A failure ends
 * the supervision (`scope_recheck`) and terminates the lead's leg in that decision.
 *
 * What it checks today: the lead holds the lead role (or admin), the account is switched on, the monitor session is in
 * the call's tenant, and the client's monitoring policy is one this build knows. Per-lead client scope is M4 (plan 04
 * §8): that table does not exist yet, so the client rule is tenant-wide — it plugs in at `leadSeesClient`, which a test
 * may replace (`overrideLeadScopeForTest`) to prove that every recheck site ends a supervision when the scope denies.
 */
export type MonitorDenial = "not_lead" | "deactivated" | "tenant" | "client_scope" | "no_lead";
export type MonitorCheck = { ok: true; notice: "always" | "silent-listen-allowed" } | { ok: false; reason: MonitorDenial };

type ClientScope = (leadUserId: string, clientId: string) => boolean;
const tenantWide: ClientScope = () => true;
let leadSeesClient: ClientScope = tenantWide;

/** Test seam: the M4 per-client scope, injected. Production never calls it (nothing outside the tests imports it). */
export function overrideLeadScopeForTest(scope: ClientScope | null): void {
  leadSeesClient = scope ?? tenantWide;
}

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
  if (!leadSeesClient(leadUserId, interaction.clientId)) return { ok: false, reason: "client_scope" };
  return { ok: true, notice: client.notice === "silent-listen-allowed" ? "silent-listen-allowed" : "always" };
}
