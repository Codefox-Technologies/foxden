import { eq } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { partners } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { findPartnerByContact } from "./repository";
import { isOfferedOption } from "@/modules/settings/option-lists";
import { getSettings } from "@/modules/settings/registry";

export type Partner = typeof partners.$inferSelect;

/** Thrown when a contact already holds a Partner record for the brand. Identity
 * is exact (contact + brand), so there is no fuzzy false-positive to override. */
export class PartnerExistsError extends Error {
  constructor(readonly existingPartnerId: string) {
    super(`partner already exists: ${existingPartnerId}`);
    this.name = "PartnerExistsError";
  }
}

interface CreatePartnerInput {
  contactId: string;
  companyId?: string | null;
  brandId: string;
  ownerId?: string | null;
  partnerLeadId?: string | null;
  name: string;
  kind?: Partner["kind"];
  partnershipNature?: string | null;
  commissionPct?: string | null;
  /** How they are paid from the start (K3): a share (the default) or a fixed amount per won deal. */
  commissionKind?: Partner["commissionKind"];
  commissionFixedCentimes?: bigint | null;
  commissionFixedCurrency?: string | null;
  agreementSigned?: boolean;
  agreementSignedAt?: string | null;
  agreementUrl?: string | null;
  agreementNotes?: string | null;
  location?: string | null;
  startDate?: string | null;
  paymentReference?: string | null;
  paymentNotes?: string | null;
  actorUserId?: string | null;
}

/** A fixed amount per won deal names an amount and one of the instance's currencies (PART-12). */
export async function assertFixedTerms(tx: DbOrTx, kind: Partner["commissionKind"] | undefined, amount: bigint | null | undefined, currency: string | null | undefined): Promise<void> {
  if (kind !== "fixed") return;
  if (amount == null || amount <= 0n) throw new Error("commission_fixed_amount_invalid");
  if (!currency || !(await getSettings(tx)).currencies.includes(currency)) throw new Error("commission_fixed_currency_invalid");
}

/** The columns a new partner's terms write: a fixed partner's amount and currency, a share partner's none. */
export const fixedTermsColumns = (t: { commissionKind?: Partner["commissionKind"]; commissionFixedCentimes?: bigint | null; commissionFixedCurrency?: string | null }) =>
  t.commissionKind === "fixed" ? { commissionKind: "fixed" as const, commissionFixedCentimes: t.commissionFixedCentimes, commissionFixedCurrency: t.commissionFixedCurrency } : {};

/** A kind a new write may store: an active option of the partner kind list (migration 0175). */
export async function assertPartnerKind(tx: DbOrTx, kind: string | undefined): Promise<void> {
  if (kind !== undefined && !(await isOfferedOption(tx, "partner_kind", kind))) {
    throw new Error(`“${kind}” is not a partner kind on this list: list_picklists partner_kind names them.`);
  }
}

/**
 * Create a Partner directly for an existing contact — used by the Partners CSV
 * import (the convert flow builds its Partner inline in partner-leads/service).
 * A signed agreement starts it `active`, otherwise `pending`.
 */
export async function createPartner(
  tx: DbOrTx,
  input: CreatePartnerInput,
): Promise<{ partnerId: string }> {
  // One Partner per (contact, brand): reject a second, don't create a duplicate.
  const existing = await findPartnerByContact(tx, input.contactId, input.brandId);
  if (existing) throw new PartnerExistsError(existing);
  await assertPartnerKind(tx, input.kind);
  await assertFixedTerms(tx, input.commissionKind, input.commissionFixedCentimes, input.commissionFixedCurrency);

  const partnerId = newId("prt");
  await tx.insert(partners).values({
    id: partnerId,
    partnerLeadId: input.partnerLeadId ?? null,
    contactId: input.contactId,
    companyId: input.companyId ?? null,
    brandId: input.brandId,
    ownerId: input.ownerId ?? null,
    name: input.name,
    ...(input.kind ? { kind: input.kind } : {}),
    partnershipNature: input.partnershipNature ?? null,
    commissionPct: input.commissionPct ?? null,
    ...fixedTermsColumns(input),
    agreementSigned: input.agreementSigned ?? false,
    agreementSignedAt: input.agreementSignedAt ?? null,
    agreementUrl: input.agreementUrl ?? null,
    agreementNotes: input.agreementNotes ?? null,
    location: input.location ?? null,
    startDate: input.startDate ?? null,
    paymentReference: input.paymentReference ?? null,
    paymentNotes: input.paymentNotes ?? null,
    status: input.agreementSigned ? "active" : "pending",
  });
  await writeAudit(tx, {
    actorUserId: input.actorUserId ?? null,
    action: "partner.created",
    entityType: "partner",
    entityId: partnerId,
    after: { name: input.name },
  });
  return { partnerId };
}

interface PartnerPatch {
  name?: string;
  kind?: Partner["kind"];
  partnershipNature?: string | null;
  /** Numeric string ("12.5"), validated 0–100 upstream; "" clears to null. */
  commissionPct?: string | null;
  /** How they are paid (PART-12). A fixed partner needs both the amount and a currency of the instance's. */
  commissionKind?: Partner["commissionKind"];
  commissionFixedCentimes?: bigint | null;
  commissionFixedCurrency?: string | null;
  agreementSigned?: boolean;
  agreementSignedAt?: string | null;
  agreementUrl?: string | null;
  agreementNotes?: string | null;
  /** Uploaded signed-agreement file (set together by the upload route; cleared
   * together by "remove"). `agreementStoredName` is the generated on-disk name. */
  agreementFileName?: string | null;
  agreementStoredName?: string | null;
  agreementContentType?: string | null;
  agreementSizeBytes?: number | null;
  status?: Partner["status"];
  location?: string | null;
  startDate?: string | null;
  paymentReference?: string | null;
  paymentNotes?: string | null;
  notes?: string | null;
  /** Who looks after the partnership; "" or null leaves it with nobody. */
  ownerId?: string | null;
}

/** Patch a Partner's terms from the detail page. Only keys present are written;
 * "" clears a text field to null. Attributed + audited. */
export async function updatePartner(
  tx: DbOrTx,
  id: string,
  patch: PartnerPatch,
  actorUserId: string,
  now = new Date(),
): Promise<void> {
  const before = (await tx.select().from(partners).where(eq(partners.id, id)).limit(1))[0];
  if (!before) throw new Error("Partner not found");
  if (patch.kind !== before.kind) await assertPartnerKind(tx, patch.kind);
  await assertFixedTerms(
    tx,
    patch.commissionKind ?? before.commissionKind,
    patch.commissionFixedCentimes !== undefined ? patch.commissionFixedCentimes : before.commissionFixedCentimes,
    patch.commissionFixedCurrency !== undefined ? patch.commissionFixedCurrency : before.commissionFixedCurrency,
  );

  await tx
    .update(partners)
    .set({
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
      ...(patch.partnershipNature !== undefined
        ? { partnershipNature: patch.partnershipNature || null }
        : {}),
      ...(patch.commissionPct !== undefined ? { commissionPct: patch.commissionPct || null } : {}),
      ...(patch.commissionKind !== undefined ? { commissionKind: patch.commissionKind } : {}),
      ...(patch.commissionFixedCentimes !== undefined ? { commissionFixedCentimes: patch.commissionFixedCentimes } : {}),
      ...(patch.commissionFixedCurrency !== undefined ? { commissionFixedCurrency: patch.commissionFixedCurrency || null } : {}),
      ...(patch.agreementSigned !== undefined ? { agreementSigned: patch.agreementSigned } : {}),
      ...(patch.agreementSignedAt !== undefined
        ? { agreementSignedAt: patch.agreementSignedAt || null }
        : {}),
      ...(patch.agreementUrl !== undefined ? { agreementUrl: patch.agreementUrl || null } : {}),
      ...(patch.agreementNotes !== undefined
        ? { agreementNotes: patch.agreementNotes || null }
        : {}),
      ...(patch.agreementFileName !== undefined
        ? { agreementFileName: patch.agreementFileName }
        : {}),
      ...(patch.agreementStoredName !== undefined
        ? { agreementStoredName: patch.agreementStoredName }
        : {}),
      ...(patch.agreementContentType !== undefined
        ? { agreementContentType: patch.agreementContentType }
        : {}),
      ...(patch.agreementSizeBytes !== undefined
        ? { agreementSizeBytes: patch.agreementSizeBytes }
        : {}),
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.location !== undefined ? { location: patch.location || null } : {}),
      ...(patch.startDate !== undefined ? { startDate: patch.startDate || null } : {}),
      ...(patch.paymentReference !== undefined
        ? { paymentReference: patch.paymentReference || null }
        : {}),
      ...(patch.paymentNotes !== undefined ? { paymentNotes: patch.paymentNotes || null } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes || null } : {}),
      ...(patch.ownerId !== undefined ? { ownerId: patch.ownerId || null } : {}),
      updatedAt: now,
    })
    .where(eq(partners.id, id));

  await writeAudit(tx, {
    actorUserId,
    action: "partner.updated",
    entityType: "partner",
    entityId: id,
    before: {
      status: before.status,
      commissionPct: before.commissionPct,
      commissionKind: before.commissionKind,
      commissionFixedCentimes: before.commissionFixedCentimes?.toString() ?? null,
      commissionFixedCurrency: before.commissionFixedCurrency,
      agreementSigned: before.agreementSigned,
      ownerId: before.ownerId,
    },
    after: { ...patch, ...(patch.commissionFixedCentimes != null ? { commissionFixedCentimes: patch.commissionFixedCentimes.toString() } : {}) },
  });
}
