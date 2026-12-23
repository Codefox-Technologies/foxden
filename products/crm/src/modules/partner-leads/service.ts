import { eq, sql as dsql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { leads, partnerLeads, partners } from "@/db/schema";
import { recordActivity, recordStageChange, writeAudit } from "@/modules/activities/service";
import { createOrMergeContact } from "@/modules/contacts/service";
import { notifyByRule, type PushPayload } from "@/modules/notifications/service";
import { isOfferedOption } from "@/modules/settings/option-lists";
import { assertFixedTerms, assertPartnerKind, fixedTermsColumns, PartnerExistsError } from "@/modules/partners/service";
import { findPartnerByContact } from "@/modules/partners/repository";

export type PartnerLead = typeof partnerLeads.$inferSelect;

/**
 * Tells whom the rule `partner_lead` names, the owner being the rep who added it. A CSV import never pops
 * up a row at a time.
 */
async function notifyPartnerLead(tx: DbOrTx, source: string, ownerId: string | null | undefined, payload: PushPayload): Promise<void> {
  if (source === "import") return;
  await notifyByRule(tx, "partner_lead", ownerId, payload);
}

/**
 * New and Contacted (and any an admin adds) are worked in any order. Converted and Disqualified are
 * terminal.
 */
import { isPartnerLeadWorkingStage } from "./statuses";
export { isPartnerLeadWorkingStage };

interface CreatePartnerLeadInput {
  firstName: string;
  lastName?: string;
  email?: string | null;
  phone?: string | null;
  hqPhone?: string | null;
  directPhone?: string | null;
  jobTitle?: string | null;
  linkedinUrl?: string | null;
  companyName?: string | null;
  brandId: string;
  source?: "website" | "outbound" | "referral" | "import" | "manual";
  sourceDetail?: string | null;
  partnershipNature?: string | null;
  /** Referral (the default), delivery or technology; the partner it becomes takes it. */
  kind?: PartnerLead["kind"];
  location?: string | null;
  message?: string | null;
  actorUserId?: string | null;
  /** The rep who adds it owns it, as with a hand-added sales lead. */
  ownerId?: string | null;
}

/**
 * Unlike inbound sales leads there is no SLA task and no repeat-fold: a rep adds each by hand, so each
 * entry is a new record.
 */
export async function createPartnerLead(
  tx: DbOrTx,
  input: CreatePartnerLeadInput,
): Promise<{ contactId: string; companyId: string | null; partnerLeadId: string }> {
  const source = input.source ?? "manual";

  const { contactId, companyId } = await createOrMergeContact(tx, {
    firstName: input.firstName,
    lastName: input.lastName ?? "",
    email: input.email ?? undefined,
    phone: input.phone ?? undefined,
    hqPhone: input.hqPhone ?? undefined,
    directPhone: input.directPhone ?? undefined,
    jobTitle: input.jobTitle ?? undefined,
    linkedinUrl: input.linkedinUrl ?? undefined,
    companyName: input.companyName ?? undefined,
    location: input.location ?? undefined,
    preferredLanguage: "en",
    source,
    sourceDetail: input.sourceDetail ?? undefined,
  });

  await assertPartnerKind(tx, input.kind);
  const partnerLeadId = newId("plead");
  await tx.insert(partnerLeads).values({
    id: partnerLeadId,
    contactId,
    companyId: companyId ?? null,
    brandId: input.brandId,
    source,
    sourceDetail: input.sourceDetail ?? null,
    partnershipNature: input.partnershipNature ?? null,
    ...(input.kind ? { kind: input.kind } : {}),
    location: input.location ?? null,
    message: input.message ?? null,
    ownerId: input.ownerId ?? null,
  });

  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: contactId,
    contactId,
    actorUserId: input.actorUserId ?? null,
    title: "Partnership lead captured",
    body: input.partnershipNature || input.message || null,
    payload: { partnerLeadId, source },
  });
  await writeAudit(tx, {
    actorUserId: input.actorUserId ?? null,
    action: "partner_lead.created",
    entityType: "partner_lead",
    entityId: partnerLeadId,
    after: { status: "new", ownerId: input.ownerId ?? null },
  });
  await notifyPartnerLead(tx, source, input.ownerId, {
    title: "New partnership lead",
    body: `${input.firstName}${input.companyName ? ` (${input.companyName})` : ""}`,
    url: `/partner-leads/${partnerLeadId}`,
  });

  return { contactId, companyId: companyId ?? null, partnerLeadId };
}

interface PartnerLeadForContactInput {
  contactId: string;
  companyId?: string | null;
  brandId: string;
  ownerId?: string | null;
  source?: "website" | "outbound" | "referral" | "import" | "manual";
  sourceDetail?: string | null;
  partnershipNature?: string | null;
  location?: string | null;
  message?: string | null;
  /** For the team notification only. */
  displayName?: string | null;
  companyName?: string | null;
  actorUserId?: string | null;
}

/** For an existing contact: no create or merge, so no risk of a duplicate. */
export async function createPartnerLeadForContact(
  tx: DbOrTx,
  input: PartnerLeadForContactInput,
): Promise<{ partnerLeadId: string }> {
  const source = input.source ?? "referral";
  const partnerLeadId = newId("plead");
  await tx.insert(partnerLeads).values({
    id: partnerLeadId,
    contactId: input.contactId,
    companyId: input.companyId ?? null,
    brandId: input.brandId,
    source,
    sourceDetail: input.sourceDetail ?? null,
    partnershipNature: input.partnershipNature ?? null,
    location: input.location ?? null,
    message: input.message ?? null,
    ownerId: input.ownerId ?? null,
  });
  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: input.contactId,
    contactId: input.contactId,
    actorUserId: input.actorUserId ?? null,
    title: "Partnership lead captured",
    body: input.partnershipNature || input.message || null,
    payload: { partnerLeadId, source },
  });
  await writeAudit(tx, {
    actorUserId: input.actorUserId ?? null,
    action: "partner_lead.created",
    entityType: "partner_lead",
    entityId: partnerLeadId,
    after: { status: "new", ownerId: input.ownerId ?? null },
  });
  await notifyPartnerLead(tx, source, input.ownerId, {
    title: "New partnership lead",
    body: `${input.displayName ?? "New"}${input.companyName ? ` (${input.companyName})` : ""}`,
    url: `/partner-leads/${partnerLeadId}`,
  });
  return { partnerLeadId };
}

export async function advancePartnerLeadStatus(
  tx: DbOrTx,
  input: { partnerLeadId: string; to: string; actorUserId: string },
  now = new Date(),
): Promise<void> {
  const row = (
    await tx.select().from(partnerLeads).where(eq(partnerLeads.id, input.partnerLeadId)).limit(1)
  )[0];
  if (!row) throw new Error("Partner lead not found");
  if (row.status === input.to) return;
  if (!isPartnerLeadWorkingStage(row.status)) {
    throw new Error(`A ${row.status} partnership lead can't change stage.`);
  }
  if (!isPartnerLeadWorkingStage(input.to) || !(await isOfferedOption(tx, "partner_lead_status", input.to))) {
    throw new Error(`“${input.to}” is not a working partnership-lead status: Convert and Disqualify end a lead, and list_picklists partner_lead_status names the rest.`);
  }
  const before = row.status;
  await tx
    .update(partnerLeads)
    .set({ status: input.to, updatedAt: now })
    .where(eq(partnerLeads.id, row.id));
  await recordStageChange(tx, {
    entity: "partner_lead",
    entityId: row.id,
    actorUserId: input.actorUserId,
    activity: {
      kind: "system",
      subjectType: "contact",
      subjectId: row.contactId,
      contactId: row.contactId,
      title: `Partnership lead stage: ${before} → ${input.to}`,
      payload: { partnerLeadId: row.id },
    },
    before: { status: before },
    after: { status: input.to },
  });
}

export async function updatePartnerLead(
  tx: DbOrTx,
  id: string,
  patch: { partnershipNature?: string | null; kind?: PartnerLead["kind"]; location?: string | null; ownerId?: string | null },
  actorUserId: string,
  now = new Date(),
): Promise<void> {
  const before = (await tx.select().from(partnerLeads).where(eq(partnerLeads.id, id)).limit(1))[0];
  if (!before) throw new Error("Partner lead not found");
  if (patch.kind !== before.kind) await assertPartnerKind(tx, patch.kind);
  await tx
    .update(partnerLeads)
    .set({
      ...(patch.partnershipNature !== undefined
        ? { partnershipNature: patch.partnershipNature || null }
        : {}),
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.location !== undefined ? { location: patch.location || null } : {}),
      ...(patch.ownerId !== undefined ? { ownerId: patch.ownerId || null } : {}),
      updatedAt: now,
    })
    .where(eq(partnerLeads.id, id));
  await writeAudit(tx, {
    actorUserId,
    action: "partner_lead.updated",
    entityType: "partner_lead",
    entityId: id,
    before: { partnershipNature: before.partnershipNature, kind: before.kind, location: before.location, ownerId: before.ownerId },
    after: { ...patch },
  });
}

/** Idempotent; a converted one cannot be disqualified. */
export async function disqualifyPartnerLead(
  tx: DbOrTx,
  input: { partnerLeadId: string; reason?: string | null; actorUserId: string },
  now = new Date(),
): Promise<void> {
  const row = (
    await tx.select().from(partnerLeads).where(eq(partnerLeads.id, input.partnerLeadId)).limit(1)
  )[0];
  if (!row) throw new Error("Partner lead not found");
  if (row.status === "disqualified") return;
  if (row.status === "converted") {
    throw new Error("A converted partnership lead can't be disqualified.");
  }
  await tx
    .update(partnerLeads)
    .set({
      status: "disqualified",
      disqualifiedReason: input.reason?.trim().slice(0, 2000) || null,
      disqualifiedAt: now,
      decisionActorId: input.actorUserId,
      updatedAt: now,
    })
    .where(eq(partnerLeads.id, row.id));
  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: row.contactId,
    contactId: row.contactId,
    actorUserId: input.actorUserId,
    title: "Partnership lead disqualified",
    body: input.reason?.trim().slice(0, 500) || null,
    payload: { partnerLeadId: row.id },
  });
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "partner_lead.disqualified",
    entityType: "partner_lead",
    entityId: row.id,
    before: { status: row.status },
    after: { status: "disqualified" },
  });
}

interface PartnerTerms {
  name: string;
  /** The partner's kind; the lead's own when not given. */
  kind?: PartnerLead["kind"];
  partnershipNature?: string | null;
  /** A numeric string ("12.5"); validated 0-100 upstream. */
  commissionPct?: string | null;
  /** A share (the default) or a fixed amount per won deal. */
  commissionKind?: "share" | "fixed";
  commissionFixedCentimes?: bigint | null;
  commissionFixedCurrency?: string | null;
  agreementSigned?: boolean;
  /** ISO date "YYYY-MM-DD" or null. */
  agreementSignedAt?: string | null;
  agreementUrl?: string | null;
  agreementNotes?: string | null;
}

/**
 * Locks the lead and is idempotent: an already converted one returns its Partner. A signed agreement
 * starts the Partner `active`, otherwise `pending`.
 */
export async function convertPartnerLead(
  tx: DbOrTx,
  input: { partnerLeadId: string; terms: PartnerTerms; actorUserId: string },
  now = new Date(),
): Promise<string> {
  await tx.execute(dsql`SELECT id FROM partner_leads WHERE id = ${input.partnerLeadId} FOR UPDATE`);
  const lead = (
    await tx.select().from(partnerLeads).where(eq(partnerLeads.id, input.partnerLeadId)).limit(1)
  )[0];
  if (!lead) throw new Error("Partner lead not found");
  if (lead.status === "converted" && lead.convertedPartnerId) return lead.convertedPartnerId;
  if (!isPartnerLeadWorkingStage(lead.status)) {
    throw new Error(`A ${lead.status} partnership lead can't be converted.`);
  }
  // One Partner per (contact, brand): a different lead may already have converted this contact. The early
  // return above covers only this lead.
  const existingPartner = await findPartnerByContact(tx, lead.contactId, lead.brandId);
  if (existingPartner) throw new PartnerExistsError(existingPartner);
  if (input.terms.kind !== lead.kind) await assertPartnerKind(tx, input.terms.kind);
  await assertFixedTerms(tx, input.terms.commissionKind, input.terms.commissionFixedCentimes, input.terms.commissionFixedCurrency);

  const partnerId = newId("prt");
  await tx.insert(partners).values({
    id: partnerId,
    partnerLeadId: lead.id,
    contactId: lead.contactId,
    companyId: lead.companyId ?? null,
    brandId: lead.brandId,
    ownerId: lead.ownerId ?? null,
    name: input.terms.name.trim(),
    // The lead's kind unless the terms name another.
    kind: input.terms.kind ?? lead.kind,
    partnershipNature: input.terms.partnershipNature ?? lead.partnershipNature ?? null,
    commissionPct: input.terms.commissionPct ?? null,
    ...fixedTermsColumns(input.terms),
    agreementSigned: input.terms.agreementSigned ?? false,
    agreementSignedAt: input.terms.agreementSignedAt ?? null,
    agreementUrl: input.terms.agreementUrl ?? null,
    agreementNotes: input.terms.agreementNotes ?? null,
    location: lead.location ?? null,
    status: input.terms.agreementSigned ? "active" : "pending",
  });

  await tx
    .update(partnerLeads)
    .set({
      status: "converted",
      convertedPartnerId: partnerId,
      convertedAt: now,
      decisionActorId: input.actorUserId,
      updatedAt: now,
    })
    .where(eq(partnerLeads.id, lead.id));

  await recordActivity(tx, {
    kind: "system",
    subjectType: "contact",
    subjectId: lead.contactId,
    contactId: lead.contactId,
    actorUserId: input.actorUserId,
    title: "Partnership lead converted into a Partner",
    payload: { partnerLeadId: lead.id, partnerId },
  });
  await writeAudit(tx, {
    actorUserId: input.actorUserId,
    action: "partner_lead.converted",
    entityType: "partner_lead",
    entityId: lead.id,
    before: { status: lead.status },
    after: { status: "converted", partnerId },
  });

  return partnerId;
}

/** Same person, company, brand and channel, owned by whoever asks. Null when there is no such lead. */
export async function createPartnerLeadFromLead(
  tx: DbOrTx,
  input: { leadId: string; partnershipNature?: string | null; actorUserId: string },
): Promise<{ partnerLeadId: string } | null> {
  const [lead] = await tx.select().from(leads).where(eq(leads.id, input.leadId)).limit(1);
  if (!lead) return null;
  return createPartnerLeadForContact(tx, {
    contactId: lead.contactId,
    companyId: lead.companyId,
    brandId: lead.brandId,
    ownerId: input.actorUserId,
    source: lead.source,
    sourceDetail: `from-lead:${input.leadId}`,
    partnershipNature: input.partnershipNature?.slice(0, 5000) || null,
    location: lead.location,
    actorUserId: input.actorUserId,
  });
}
