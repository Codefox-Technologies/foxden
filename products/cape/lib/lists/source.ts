import { and, eq } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { leadNumbers, leads, lists } from "@/lib/db/schema/lists";
import type { AdmissionEvidence } from "@/lib/outbound/admission";

/**
 * Plan 03 P6: a call with `source: 'list'` names its lead (`source_ref`). What the engine reads from it, never from
 * the browser: the lead is this client's, the number dialled is one of its active numbers, and the list is the one it
 * says. The dial decision also requires the lead to be held by the dialling agent and the list `ready`
 * (`lib/engine/outbound.ts`); the agent's join and the fence read the same lead again for the evidence.
 */
export type ListSource = { lead: typeof leads.$inferSelect; list: typeof lists.$inferSelect; number: typeof leadNumbers.$inferSelect };

export async function listSource(tx: Tx, a: { leadId: string; tenantId: string; clientId: string; to: string }, lock = false): Promise<ListSource | null> {
  const q = tx.select().from(leads).where(and(eq(leads.id, a.leadId), eq(leads.tenantId, a.tenantId), eq(leads.clientId, a.clientId)));
  const [lead] = lock ? await q.for("update") : await q;
  if (!lead) return null;
  const [list] = await tx.select().from(lists).where(eq(lists.id, lead.listId));
  const [number] = await tx.select().from(leadNumbers).where(and(eq(leadNumbers.leadId, lead.id), eq(leadNumbers.e164, a.to)));
  return list && number ? { lead, list, number } : null;
}

/**
 * What a list call rests on, as the admission records it. The list's own declared basis and the row it came from go
 * on every admission row (`evidence.list`); an existing-customer record the row's reference made (or found) is the
 * `existing-customer` evidence. Consent is never a list's: the admission reads the ledger itself.
 */
export function listBasis(s: ListSource): { evidence: AdmissionEvidence | null; list: { listId: string; leadId: string; row: number; basis: string | null } } {
  return { evidence: s.lead.customerRecordId ? { kind: "existing-customer", ref: s.lead.customerRecordId } : null,
    list: { listId: s.list.id, leadId: s.lead.id, row: s.lead.rowNumber, basis: s.list.salesBasis } };
}
