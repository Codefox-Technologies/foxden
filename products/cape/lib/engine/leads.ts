import { and, eq } from "drizzle-orm";
import { agentSessions } from "@/lib/db/schema/scope";
import { leadNumbers, leads, lists } from "@/lib/db/schema/lists";
import { campaigns } from "@/lib/db/schema/campaigns";
import { callerIdChain } from "@/lib/campaigns/facts";
import type { LeadCallRefusal } from "@/lib/lists/types";
import { decide, type Decision } from "./decide";
import type { EngineLease } from "./lease";
import { dialInDecision, dialLine, dialSwitches, withDestinationRate, type DialResult } from "./outbound";

/**
 * One decision that locks the lead, checks this agent holds it, that its list is `ready` and that the number is one
 * of its active ones, then makes the dial pad's own dial with `source: 'list'`. The admission runs again as on every
 * call: the scrub at load is never the last word. A refused dial changes nothing. Another client's line as caller ID
 * is refused, never presented.
 */
export async function dialLead(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; leadId: string; numberId: string }):
  Promise<DialResult | { status: "refused"; reason: LeadCallRefusal }> {
  return dialSwitches() ?? withDestinationRate(() => decide(owner, d => dialLeadIn(d, args)));
}

/** Runs inside a decision the caller holds. */
export async function dialLeadIn(d: Decision, args: { userId: string; agentSessionId: string; generation: number; leadId: string; numberId: string;
  /** A power step never waits on a number lock another decision holds (`dialInDecision`'s `noWait`). */
  noWait?: boolean }):
  Promise<DialResult | { status: "refused"; reason: LeadCallRefusal }> {
  {
    const { tx } = d;
    const [lead] = await tx.select().from(leads).where(eq(leads.id, args.leadId)).for("update");
    const [session] = await tx.select({ tenantId: agentSessions.tenantId }).from(agentSessions).where(eq(agentSessions.id, args.agentSessionId));
    if (!lead || (session && session.tenantId !== lead.tenantId)) return { status: "refused", reason: "lead_not_found" } as const;
    if (lead.state !== "previewing" || lead.claimedBy !== args.userId) return { status: "refused", reason: "not_yours" } as const;
    const [list] = await tx.select().from(lists).where(eq(lists.id, lead.listId));
    if (!list || list.state !== "ready" || !list.purpose) return { status: "refused", reason: "list_not_ready" } as const;
    const [number] = await tx.select().from(leadNumbers).where(and(eq(leadNumbers.id, args.numberId), eq(leadNumbers.leadId, lead.id)));
    if (!number?.active) return { status: "refused", reason: "number_inactive" } as const;
    const [campaign] = list.campaignId ? await tx.select({ numberId: campaigns.numberId }).from(campaigns).where(eq(campaigns.id, list.campaignId)) : [];
    const fromNumberId = callerIdChain(lead, list, campaign ?? null);
    if (list.campaignId && !fromNumberId && (await dialLine(tx, lead.tenantId, null, number.e164))?.clientId !== lead.clientId)
      return { status: "refused", reason: "admission_refused", detail: "no_caller_id" } as const;
    const result = await dialInDecision(d, { userId: args.userId, agentSessionId: args.agentSessionId, generation: args.generation, to: number.e164,
      fromNumberId, purpose: list.purpose as "reply" | "service" | "sales", source: "list", sourceRef: lead.id, noWait: args.noWait });
    if (result.status !== "dialling") return result;
    await d.event("lead.dialled", { leadId: lead.id, listId: list.id, row: lead.rowNumber, numberId: number.id, userId: args.userId,
      attemptId: result.attemptId }, { tenantId: lead.tenantId, clientId: lead.clientId, interactionId: result.interactionId });
    return result;
  }
}
