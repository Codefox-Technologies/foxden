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
 * Plan 03 P6: **Call** on the Preview card — a preview call from a list. One decision that locks the lead, checks it
 * is the one this agent holds (`leads.state = 'previewing'`, `claimed_by` = her: two agents never preview, let alone
 * call, the same lead), that its list is `ready` (its scrub finished, not archived) and that the number chosen is one
 * of the lead's active numbers — then makes the dial pad's own dial with `source: 'list'` and the lead as its
 * `source_ref`, as the kind of call the list declares and from the list's line. So the lawful-call admission runs on
 * it as on every call — at the dial, at her join and at the fence — with the lead's evidence and the list on every row
 * (`lib/lists/source.ts`): the scrub at load is never the last word.
 *
 * A refused dial changes nothing; the lead stays hers until she skips it or takes the next one
 * (`lib/lists/preview.ts`), so Try again after a busy line dials it again — on a campaign's list (plan 03 P7) only once
 * the retry rules allow it (the admission's rule 9). The caller ID is the chain's first link that is set: the lead's own,
 * its list's, its campaign's, else the line the number would go out on with none set (`dialLine`: a line in its country,
 * else the cheapest stored price, else Settings → Calling's fallback line; `01` §2.7) — which a campaign's call takes only
 * when it is the campaign's client's (8b-1 review fixes, M7): another client's line is refused as "set a caller ID", never
 * presented.
 */
export async function dialLead(owner: EngineLease, args: { userId: string; agentSessionId: string; generation: number; leadId: string; numberId: string }):
  Promise<DialResult | { status: "refused"; reason: LeadCallRefusal }> {
  return dialSwitches() ?? withDestinationRate(() => decide(owner, d => dialLeadIn(d, args)));
}

/** `dialLead`'s body, inside a decision the caller holds — the Preview card's Call, and (plan 07 P3) a power run's step. */
export async function dialLeadIn(d: Decision, args: { userId: string; agentSessionId: string; generation: number; leadId: string; numberId: string;
  /** Review F4 M6: a power step never waits on a number lock another decision holds (`dialInDecision`'s `noWait`). */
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
