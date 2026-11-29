import { and, desc, eq, ne } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { deals, leads, pipelineStages, users } from "@/db/schema";
import { openDealForContact } from "@/modules/deals/contacts";
import { OFF_LADDER_KEYS, STAGE_KEY } from "@/modules/leads/stage-roles";
import { leadStages } from "@/modules/settings/option-lists";
import { getSettings } from "@/modules/settings/registry";

/** Where a person stands in Fennec: the record whose page to open, in this instance's words. */
export interface Standing {
  kind: "deal" | "lead" | "contact";
  id: string;
  /** This instance's word for the kind ("Opportunity", "Lead", or what an admin renamed them to). */
  label: string;
  /** The deal's pipeline stage or the lead's stage, by its label; null for a contact. */
  stage: string | null;
  ownerName: string | null;
  /** Only a working relationship's owner: the open deal's, else a working lead's (what Cape routes on). */
  ownerEmail: string | null;
}

/**
 * Bastian: an inbound call names the caller and opens the page to read before answering. Their open
 * opportunity first, else their newest lead that was not converted (a working one before a parked or disqualified
 * one), else the contact alone. Read by Cape's signed lookup and by `find_contact_by_phone`.
 */
export async function standingOf(db: DbOrTx, contactId: string): Promise<Standing> {
  const { leadNoun, opportunityNoun } = await getSettings(db);
  const deal = await openDealForContact(db, contactId);
  if (deal) {
    const [row] = await db
      .select({ stage: pipelineStages.name })
      .from(deals)
      .leftJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
      .where(eq(deals.id, deal.id))
      .limit(1);
    const owner = await ownerOf(db, deal.ownerId);
    return { kind: "deal", id: deal.id, label: opportunityNoun[0]!, stage: row?.stage ?? null, ownerName: owner?.name ?? null, ownerEmail: owner?.email ?? null };
  }
  const rows = await db
    .select({ id: leads.id, status: leads.status, ownerId: leads.ownerId })
    .from(leads)
    .where(and(eq(leads.contactId, contactId), ne(leads.status, STAGE_KEY.converted)))
    .orderBy(desc(leads.createdAt), desc(leads.id))
    .limit(20);
  const lead = rows.find((r) => !OFF_LADDER_KEYS.includes(r.status)) ?? rows[0];
  if (!lead) return { kind: "contact", id: contactId, label: "Contact", stage: null, ownerName: null, ownerEmail: null };
  const stage = (await leadStages(db)).find((s) => s.key === lead.status)?.label ?? lead.status;
  const owner = await ownerOf(db, lead.ownerId);
  const working = !OFF_LADDER_KEYS.includes(lead.status);
  return { kind: "lead", id: lead.id, label: leadNoun[0]!, stage, ownerName: owner?.name || owner?.email || null, ownerEmail: working ? owner?.email ?? null : null };
}

async function ownerOf(db: DbOrTx, ownerId: string | null): Promise<{ name: string; email: string } | undefined> {
  if (!ownerId) return undefined;
  const [user] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, ownerId)).limit(1);
  return user;
}
