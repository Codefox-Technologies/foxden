import { eq } from "drizzle-orm";
import type { Role } from "@codefox/shared/access";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, deals, leads, partners } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { dealHasOutstandingPayouts } from "./repository";
import { kindEarns } from "@/modules/settings/option-lists";

export type AttributableEntity = "lead" | "contact" | "company" | "deal";

/**
 * lead.partner_id ?? contact.partner_id ?? company.partner_id. `conflict` is true when more than one
 * distinct source names a partner: the deal still takes the first, but is flagged for a human.
 */
export function resolveDealPartner(sources: {
  leadPartnerId: string | null;
  contactPartnerId: string | null;
  companyPartnerId: string | null;
}): { partnerId: string | null; conflict: boolean } {
  const ordered = [sources.leadPartnerId, sources.contactPartnerId, sources.companyPartnerId];
  const partnerId = ordered.find((x): x is string => x != null) ?? null;
  const distinct = new Set(ordered.filter((x): x is string => x != null));
  return { partnerId, conflict: distinct.size > 1 };
}

/**
 * The lead's partner, else its contact's, else its company's, and only one whose kind earns. Both ways a
 * lead reaches a deal must call it (qualifying it, and addDealContact), or a referral is a commission
 * nobody pays. The raw sources come back so the caller can audit a disagreement.
 */
export async function referralPartnerForLead(
  tx: DbOrTx,
  lead: { partnerId: string | null; contactId: string },
  companyId: string | null | undefined,
): Promise<{
  partnerId: string | null;
  conflict: boolean;
  sources: {
    leadPartnerId: string | null;
    contactPartnerId: string | null;
    companyPartnerId: string | null;
  };
}> {
  const contactPartnerId =
    (
      await tx
        .select({ p: contacts.partnerId })
        .from(contacts)
        .where(eq(contacts.id, lead.contactId))
        .limit(1)
    )[0]?.p ?? null;
  const companyPartnerId = companyId
    ? ((
        await tx
          .select({ p: companies.partnerId })
          .from(companies)
          .where(eq(companies.id, companyId))
          .limit(1)
      )[0]?.p ?? null)
    : null;

  const sources = { leadPartnerId: lead.partnerId, contactPartnerId, companyPartnerId };
  const { partnerId, conflict } = resolveDealPartner(sources);
  if (!partnerId) return { partnerId: null, conflict: false, sources };

  const kind = (
    await tx.select({ kind: partners.kind }).from(partners).where(eq(partners.id, partnerId)).limit(1)
  )[0]?.kind;
  // Only a kind that earns credits a deal.
  if (!kind || !(await kindEarns(tx, kind))) return { partnerId: null, conflict: false, sources };
  return { partnerId, conflict, sources };
}

async function readPartnerId(
  tx: DbOrTx,
  entity: AttributableEntity,
  id: string,
): Promise<string | null | undefined> {
  switch (entity) {
    case "lead":
      return (await tx.select({ p: leads.partnerId }).from(leads).where(eq(leads.id, id)).limit(1))[0]
        ?.p;
    case "contact":
      return (
        await tx.select({ p: contacts.partnerId }).from(contacts).where(eq(contacts.id, id)).limit(1)
      )[0]?.p;
    case "company":
      return (
        await tx
          .select({ p: companies.partnerId })
          .from(companies)
          .where(eq(companies.id, id))
          .limit(1)
      )[0]?.p;
    case "deal":
      return (await tx.select({ p: deals.partnerId }).from(deals).where(eq(deals.id, id)).limit(1))[0]
        ?.p;
  }
}

async function writePartnerId(
  tx: DbOrTx,
  entity: AttributableEntity,
  id: string,
  partnerId: string | null,
  now: Date,
  resetSplit = false,
): Promise<void> {
  switch (entity) {
    case "lead":
      await tx.update(leads).set({ partnerId, updatedAt: now }).where(eq(leads.id, id));
      return;
    case "contact":
      await tx.update(contacts).set({ partnerId, updatedAt: now }).where(eq(contacts.id, id));
      return;
    case "company":
      await tx.update(companies).set({ partnerId, updatedAt: now }).where(eq(companies.id, id));
      return;
    case "deal":
      // A human has now decided who is credited, so the conflict flag clears. When the partner changes or is
      // cleared, the agreed percentage resets to 0 and unconfirmed: a rate is never carried onto a different
      // partner.
      await tx
        .update(deals)
        .set({
          partnerId,
          partnerAttributionConflict: false,
          ...(resetSplit
            ? { partnerPct: "0", partnerPctConfirmedAt: null, partnerPctConfirmedBy: null }
            : {}),
          updatedAt: now,
        })
        .where(eq(deals.id, id));
      return;
  }
}

/**
 * The one place for every reason a partner may not be credited with a record. Both write paths use it: a
 * member picking a partner, and `createInboundLead` for a portal referral. Throws, because every caller
 * has to stop on a refusal.
 */
export async function assertPartnerCanBeCredited(
  tx: DbOrTx,
  partnerId: string,
  record: { contactId: string | null; companyId: string | null },
): Promise<void> {
  const partner = (
    await tx
      .select({
        status: partners.status,
        kind: partners.kind,
        contactId: partners.contactId,
        companyId: partners.companyId,
      })
      .from(partners)
      .where(eq(partners.id, partnerId))
      .limit(1)
  )[0];
  if (!partner) throw new Error("partner_not_found");
  if (partner.status !== "active" && partner.status !== "pending") {
    throw new Error("partner_not_attributable");
  }
  // Only a partner whose kind earns can be credited. Enforced here, not only in the picker, so the MCP tool,
  // the server action and the portal cannot bypass it.
  if (!(await kindEarns(tx, partner.kind))) throw new Error("partner_not_referral");
  // A partner is never the introducer of their own contact or company.
  if (record.contactId && record.contactId === partner.contactId) {
    throw new Error("partner_own_contact");
  }
  if (record.companyId && record.companyId === partner.companyId) {
    throw new Error("partner_own_company");
  }

  // Somebody else already introduced this person or company. An outside partner can create the row, and
  // `createOrMergeContact` merges onto an existing contact, so without this they would be credited with a
  // rival's introduction. Both callers turn it into an unattributed, conflicted record that a human
  // resolves.
  const claimed = await Promise.all([
    record.contactId
      ? tx.select({ partnerId: contacts.partnerId }).from(contacts).where(eq(contacts.id, record.contactId)).limit(1)
      : Promise.resolve([]),
    record.companyId
      ? tx.select({ partnerId: companies.partnerId }).from(companies).where(eq(companies.id, record.companyId)).limit(1)
      : Promise.resolve([]),
  ]);
  for (const [rows, error] of [
    [claimed[0], "partner_conflicts_contact"],
    [claimed[1], "partner_conflicts_company"],
  ] as const) {
    const existing = rows[0]?.partnerId;
    if (existing && existing !== partnerId) throw new Error(error);
  }
}

/**
 * Any signed-in user may set who introduced a record, in the caller's transaction, audited. Only `active`
 * or `pending` partners can be newly attributed; an `ended` one keeps what it has. It never sets a
 * percentage, but on a deal, changing the credited partner destroys the agreed one, so that has its own
 * guards below.
 */
export async function setPartnerAttribution(
  tx: DbOrTx,
  input: { entity: AttributableEntity; entityId: string; partnerId: string | null },
  actor: { userId: string; role: Role },
  now = new Date(),
): Promise<{ ok: true }> {
  const { entity, entityId, partnerId } = input;

  if (partnerId) {
    let sides: { contactId: string | null; companyId: string | null };
    if (entity === "contact") sides = { contactId: entityId, companyId: null };
    else if (entity === "company") sides = { contactId: null, companyId: entityId };
    else {
      // Checked against both of the record's sides, for a lead too: `resolveDealPartner` copies a lead's partner
      // onto the deal, so a lead must not be a way around the company check.
      const table = entity === "lead" ? leads : deals;
      const record = (
        await tx
          .select({ contactId: table.contactId, companyId: table.companyId })
          .from(table)
          .where(eq(table.id, entityId))
          .limit(1)
      )[0];
      sides = { contactId: record?.contactId ?? null, companyId: record?.companyId ?? null };
    }
    await assertPartnerCanBeCredited(tx, partnerId, sides);
  }

  const before = await readPartnerId(tx, entity, entityId);
  if (before === undefined) throw new Error("entity_not_found");
  const resetSplit = entity === "deal" && before !== partnerId;

  if (resetSplit) {
    // Changing the credited partner clears a confirmed percentage, so this needs the guards
    // `confirmPartnerPercentage` has. `for update`, because a concurrent `confirmPartnerPercentage` or
    // `recordPartnerPayout` landing before the write would be erased.
    const deal = (
      await tx
        .select({ ownerId: deals.ownerId, confirmedAt: deals.partnerPctConfirmedAt })
        .from(deals)
        .where(eq(deals.id, entityId))
        .for("update")
        .limit(1)
    )[0];

    // Only for a confirmed rate: an unconfirmed deal stays open to anybody.
    if (deal?.confirmedAt && actor.role !== "admin" && deal.ownerId !== actor.userId) {
      throw new Error("forbidden");
    }

    // Asked apart from the confirmation, because `recordPartnerPayout` never needs a confirmed percentage.
    // Payout rows keep naming the partner who was paid, so re-pointing the deal would credit two partners: the
    // payment has to be clawed back first. Outstanding, not "has any": a clawback is a negative row, never a
    // deletion, so only netting to zero per currency shows the money came back.
    if (await dealHasOutstandingPayouts(tx, entityId)) {
      throw new Error("payouts_exist");
    }
  }

  await writePartnerId(tx, entity, entityId, partnerId, now, resetSplit);

  await writeAudit(tx, {
    actorUserId: actor.userId,
    action: partnerId ? `${entity}.partner_attributed` : `${entity}.partner_attribution_cleared`,
    entityType: entity,
    entityId,
    before: { partnerId: before },
    after: { partnerId },
  });
  return { ok: true };
}
