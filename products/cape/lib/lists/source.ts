import { and, eq } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { leadNumbers, leads, lists } from "@/lib/db/schema/lists";
import type { AdmissionEvidence } from "@/lib/outbound/admission";

/** Read from the lead, never from the browser. */
export type ListSource = { lead: typeof leads.$inferSelect; list: typeof lists.$inferSelect; number: typeof leadNumbers.$inferSelect };

export async function listSource(tx: Tx, a: { leadId: string; tenantId: string; clientId: string; to: string }, lock = false): Promise<ListSource | null> {
  const q = tx.select().from(leads).where(and(eq(leads.id, a.leadId), eq(leads.tenantId, a.tenantId), eq(leads.clientId, a.clientId)));
  const [lead] = lock ? await q.for("update") : await q;
  if (!lead) return null;
  const [list] = await tx.select().from(lists).where(eq(lists.id, lead.listId));
  const [number] = await tx.select().from(leadNumbers).where(and(eq(leadNumbers.leadId, lead.id), eq(leadNumbers.e164, a.to)));
  return list && number ? { lead, list, number } : null;
}

/** Consent is never a list's: the admission reads the ledger itself. */
export function listBasis(s: ListSource): { evidence: AdmissionEvidence | null; list: { listId: string; leadId: string; row: number; basis: string | null } } {
  return { evidence: s.lead.customerRecordId ? { kind: "existing-customer", ref: s.lead.customerRecordId } : null,
    list: { listId: s.list.id, leadId: s.lead.id, row: s.lead.rowNumber, basis: s.list.salesBasis } };
}
