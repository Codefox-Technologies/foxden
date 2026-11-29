import { eq } from "drizzle-orm";
import type { Role } from "@codefox/shared/access";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, deals, leads, partners } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { dealHasOutstandingPayouts } from "./repository";
import { kindEarns } from "@/modules/settings/option-lists";

/** The four records a partner can be attributed to. */
export type AttributableEntity = "lead" | "contact" | "company" | "deal";

/**
 * The inheritance rule for a deal born from a lead (PRD §7):
 *
 *   deals.partner_id := lead.partner_id ?? contact.partner_id ?? company.partner_id
 *
 * Pure so the precedence + conflict logic has one runnable test. `conflict` is
 * true when more than one *distinct* non-null source names a partner — the deal
 * still takes the lead's (first in precedence), but is flagged for a human.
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
 * Who introduced the business behind a lead: the lead's own partner, else its
 * contact's, else its company's — gated to `referral` partners the way
 * setPartnerAttribution gates a direct credit, so a partner reclassified to
 * delivery/technology after the fact is never newly credited.
 *
 * Shared because a lead reaches a deal two ways now: qualifying it mints one,
 * attaching it to an existing one joins it (addDealContact). A referral that
 * survived only the first route would be a commission nobody paid. The raw
 * sources come back so the caller can audit the disagreement it flags.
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
  // Only a kind that earns credits a deal (the kind's role, migration 0175).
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
      // Explicitly choosing (or clearing) a deal's partner resolves any convert-time
      // conflict flag — a human has now decided who is credited. When the credited
      // partner actually CHANGES (or is cleared), the agreed percentage no longer
      // belongs to anyone: reset it to 0/unconfirmed so a rate is never silently
      // carried onto a different partner (PRD §7, AC #9).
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
 * Every reason a partner may NOT be credited with introducing a record, in one
 * place, checked against the record's own two sides.
 *
 * Extracted rather than duplicated because there are now TWO write paths into
 * `partner_id` — this one, where a member picks a partner on a record that
 * already exists, and `createInboundLead`, where a partner submits a referral
 * through the portal and the lead is born credited (Phase 3, S-3). A second copy
 * of these four checks is a second place for them to drift, and the drift would
 * be invisible: the portal path would simply be more permissive than the screen.
 *
 * Throws rather than returning a verdict, because every caller's honest answer
 * to a refusal is to stop.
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
  // Only a partner whose kind earns introduces business (Bastian #4; the kind's
  // role since migration 0175, referral out of the box): delivery / technology
  // partners never earn a referral, so they can't be credited as an introducer.
  // Enforced at the write boundary (not just the picker) so the MCP tool, the
  // server action and the portal can't bypass it.
  if (!(await kindEarns(tx, partner.kind))) throw new Error("partner_not_referral");
  // A partner is never the introducer of their own contact or company.
  if (record.contactId && record.contactId === partner.contactId) {
    throw new Error("partner_own_contact");
  }
  if (record.companyId && record.companyId === partner.companyId) {
    throw new Error("partner_own_company");
  }

  // Somebody else already introduced this person or this company.
  //
  // This never mattered while `leads.partner_id` had one writer: a member
  // pressing a button on a record in front of them can see whose name is
  // already on the contact. It matters now, because an external party can
  // create the row — and `createOrMergeContact` MERGES onto an existing contact
  // rather than creating one, so a second partner naming somebody a rival
  // introduced six months ago would have been credited with them on a fresh
  // lead, without anything on screen disagreeing.
  //
  // Flagged rather than silently overwritten: both callers turn this into an
  // unattributed, conflicted record that a human resolves, which is the same
  // answer the fold path gives for the same question.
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
 * Attribute a partner to a lead, contact, company or deal — or clear it
 * (`partnerId: null`). Rules (PRD §7):
 * - Only `active`/`pending` partners can be *newly* attributed. An `ended`
 *   partner keeps any existing attribution but cannot be freshly set here.
 * - A partner is never the introducer of *their own* contact or company.
 * - Attribution never sets a percentage — it only records who introduced the
 *   record. Every write is audited in the caller's transaction.
 *
 * Setting attribution is open to any authenticated user (PRD §12) — with one
 * exception, below: on a deal, changing the credited partner *destroys* the
 * agreed percentage, and that is a different act from recording who introduced
 * something.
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
      // A lead and a deal are checked identically, against BOTH of the record's
      // sides. The lead branch used to compare only the contact, which made it a
      // way around the company check: attribute the partner to a lead at their
      // own company, qualify it, and `resolveDealPartner` copies the partner
      // straight onto the deal, where attributing it directly is refused.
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
  // A deal whose credited partner changes (or clears) must not keep the old
  // agreed percentage — see writePartnerId.
  const resetSplit = entity === "deal" && before !== partnerId;

  if (resetSplit) {
    // The picker is a second door onto an edit `confirmPartnerPercentage`
    // guards, and it had neither of that function's guards. Changing the
    // credited partner here resets `partner_pct` and clears the confirmation,
    // so a member who is neither an admin nor the deal's owner could erase a
    // negotiated, confirmed rate on a deal that had already paid out, with
    // nothing on screen and only an audit row to reconstruct it from.
    // `for update` because both branches below decide on state another
    // transaction can be changing right now: a concurrent
    // `confirmPartnerPercentage` or `recordPartnerPayout` landing between this
    // SELECT and the write would be erased by a caller this guard would have
    // refused. Locking the deal row makes those serialize on it.
    const deal = (
      await tx
        .select({ ownerId: deals.ownerId, confirmedAt: deals.partnerPctConfirmedAt })
        .from(deals)
        .where(eq(deals.id, entityId))
        .for("update")
        .limit(1)
    )[0];

    // Authorization is about destroying a CONFIRMED rate — an unconfirmed deal
    // stays open to anybody, per PRD §12.
    if (deal?.confirmedAt && actor.role !== "admin" && deal.ownerId !== actor.userId) {
      throw new Error("forbidden");
    }

    // Payouts are a separate question and deliberately NOT nested under the
    // confirmation. `recordPartnerPayout` never requires a confirmed percentage
    // — it needs an attributed partner and an admin-or-owner caller — so a deal
    // can carry payouts with `partner_pct_confirmed_at` still null, and that
    // deal was exactly as re-pointable as one with no money against it at all.
    //
    // Refused outright rather than gated behind a confirmation: re-pointing the
    // deal does NOT move its payout rows — they keep naming the partner who was
    // paid — so allowing it would leave the ledger crediting one partner and the
    // deal crediting another. Correcting a wrong attribution after a payment
    // means clawing the payment back first, which the deal page already does.
    //
    // OUTSTANDING, not "has any". A clawback is a negative row, never a
    // deletion, so a row count stays true forever and the remedy this refusal
    // names could never satisfy it — the deal would be stuck crediting the
    // wrong partner with no way out but hand-written SQL. Netting to zero per
    // currency is what "the money came back" actually looks like.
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
