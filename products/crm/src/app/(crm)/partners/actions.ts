"use server";

import { importCsvIntoBrand } from "@/lib/csv-import-action";
import { getTranslations } from "next-intl/server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { assignOwnerAction } from "@/lib/record-field-actions";
import { features } from "@/config/env";
import { setPartnerAttribution, type AttributableEntity } from "@/modules/partners/attribution";
import { commitPartnersImport } from "@/modules/partners/import";
import { updatePartner } from "@/modules/partners/service";
import { partnerUpdateSchema } from "@/modules/partners/validation";
import type { ActionState } from "@codefox/shared/http/action";
import { parseAmountToCentimes } from "@/common/money";

export interface PartnersImportState {
  error?: string;
  created?: number;
  skipped?: number;
  /** Rows whose contact already had a Partner — skipped as duplicates on re-import. */
  deduped?: number;
}

/** Mass-import Partners from an uploaded CSV. */
export async function importPartnersAction(
  _previous: PartnersImportState,
  formData: FormData,
): Promise<PartnersImportState> {
  const user = await requireUser();
  return importCsvIntoBrand(formData, "/partners", (tx, csv) =>
    commitPartnersImport(tx, csv.headers, csv.rows, csv.mapping, csv.brandId, user.id),
  );
}

/**
 * Edit a Partner's terms (status, commission, signed agreement, nature). Bound
 * with the partner id so the detail-page form posts only the fields.
 *
 * Returns a refusal rather than swallowing it. It used to `return;` on a schema
 * failure, and the page is `force-dynamic`, so one bad value — "12,5" in the
 * percentage, a 600-character SharePoint URL in the agreement field — re-read
 * every field from the database, threw away the other twelve edits made in the
 * same pass, and said nothing.
 */
export async function updatePartnerAction(
  partnerId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  if (!partnerId) return {};
  const parsed = partnerUpdateSchema.safeParse({
    name: formData.get("name") ?? undefined,
    status: formData.get("status") || undefined,
    kind: formData.get("kind") || undefined,
    partnershipNature: formData.get("partnershipNature") || "",
    commissionPct: formData.get("commissionPct") || "",
    commissionKind: formData.get("commissionKind") || undefined,
    commissionFixedAmount: formData.get("commissionFixedAmount") || "",
    commissionFixedCurrency: formData.get("commissionFixedCurrency") || "",
    agreementSigned: formData.get("agreementSigned") || "",
    agreementSignedAt: formData.get("agreementSignedAt") || "",
    agreementUrl: formData.get("agreementUrl") || "",
    agreementNotes: formData.get("agreementNotes") || "",
    location: formData.get("location") || "",
    startDate: formData.get("startDate") || "",
    paymentReference: formData.get("paymentReference") || "",
    paymentNotes: formData.get("paymentNotes") || "",
    notes: formData.get("notes") || "",
  });
  if (!parsed.success) {
    const t = await getTranslations("partners.form.errors");
    // One message per field that can actually be wrong from this form, so the
    // person is told which box to look at rather than "invalid input".
    const field = parsed.error.issues[0]?.path[0];
    const known = ["name", "commissionPct", "agreementUrl", "agreementNotes", "paymentNotes", "partnershipNature", "notes", "location", "paymentReference"];
    return { error: t(typeof field === "string" && known.includes(field) ? field : "generic") };
  }
  // A fixed amount per won deal (PART-12): typed as on any money field, kept in minor units.
  const fixed = parsed.data.commissionKind === "fixed";
  let fixedCentimes: bigint | null = null;
  if (fixed) {
    try {
      fixedCentimes = parseAmountToCentimes(parsed.data.commissionFixedAmount ?? "");
    } catch {
      return { error: (await getTranslations("partners.form.errors"))("commissionFixedAmount") };
    }
  }
  try {
    await db.transaction((tx) =>
      updatePartner(
        tx,
        partnerId,
        {
          name: parsed.data.name,
          status: parsed.data.status,
          kind: parsed.data.kind,
          partnershipNature: parsed.data.partnershipNature ?? null,
          commissionPct: parsed.data.commissionPct ?? null,
          commissionKind: parsed.data.commissionKind,
          ...(fixed ? { commissionFixedCentimes: fixedCentimes, commissionFixedCurrency: parsed.data.commissionFixedCurrency ?? null } : {}),
          agreementSigned: parsed.data.agreementSigned,
          agreementSignedAt: parsed.data.agreementSignedAt ?? null,
          agreementUrl: parsed.data.agreementUrl ?? null,
          agreementNotes: parsed.data.agreementNotes ?? null,
          location: parsed.data.location ?? null,
          startDate: parsed.data.startDate ?? null,
          paymentReference: parsed.data.paymentReference ?? null,
          paymentNotes: parsed.data.paymentNotes ?? null,
          notes: parsed.data.notes ?? null,
        },
        user.id,
      ),
    );
  } catch (err) {
    // A fixed amount without an amount or a currency of the instance's is told; a
    // vanished partner (a lost race) falls through and revalidates.
    const code = err instanceof Error ? err.message : "";
    if (code === "commission_fixed_amount_invalid" || code === "commission_fixed_currency_invalid") {
      return { error: (await getTranslations("partners.form.errors"))(code === "commission_fixed_amount_invalid" ? "commissionFixedAmount" : "commissionFixedCurrency") };
    }
  }
  revalidatePath("/partners");
  revalidatePath(`/partners/${partnerId}`);
  return {};
}

/** The header's owner menu, as on the company page: the owner alone. */
export async function assignPartnerOwnerAction(partnerId: string, ownerId: string): Promise<ActionState> {
  return assignOwnerAction("/partners", partnerId, ownerId, (tx, owner, actorUserId) =>
    updatePartner(tx, partnerId, { ownerId: owner }, actorUserId),
  );
}

/** The list path that shows each attributable entity — used to revalidate the
 * detail page after an attribution change. */
const ENTITY_PATH: Record<AttributableEntity, string> = {
  lead: "leads",
  contact: "contacts",
  company: "companies",
  deal: "deals",
};

/**
 * Attribute (or clear) the partner who introduced a lead/contact/company/deal,
 * from the picker on that record's detail page. Any authenticated user may set
 * attribution (PRD §12); the service audits it.
 *
 * Refusals are RETURNED, not swallowed. They used to be caught and discarded on
 * the reasoning that "the picker never offers those" — which was not true (the
 * lead and deal pickers offered partners the write boundary rejects) and stopped
 * being enough the moment a refusal could depend on the deal's own state rather
 * than on which option was chosen. A Save that quietly does nothing is how
 * somebody concludes the CRM is broken.
 */
export async function setPartnerAttributionAction(
  entity: AttributableEntity,
  entityId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  // Bound on the lead, contact, company and deal detail pages — core routes the
  // proxy never matches — so this one action outlives its card when the module
  // is switched off. The rest of this file posts to `/partners/*`, which the
  // proxy already refuses.
  if (!features.module("partners")) return {};
  const user = await requireUser();
  if (!entityId) return {};
  const raw = formData.get("partnerId");
  const partnerId = raw && String(raw).trim() ? String(raw) : null;
  try {
    await db.transaction((tx) =>
      setPartnerAttribution(tx, { entity, entityId, partnerId }, { userId: user.id, role: user.role }),
    );
  } catch (e) {
    const t = await getTranslations("attribution.errors");
    const code = e instanceof Error ? e.message : "";
    const known = ["forbidden", "payouts_exist", "partner_own_contact", "partner_own_company", "partner_not_referral", "partner_not_attributable"];
    // An unrecognised failure is a lost race or a bug, not something to explain
    // to the user in the CRM's own words — say the general thing and let the
    // audit and the logs carry the detail.
    return { error: t(known.includes(code) ? code : "generic") };
  }
  revalidatePath(`/${ENTITY_PATH[entity]}/${entityId}`);
  return {};
}

/** Detach the uploaded signed-agreement file from a Partner (clears the four
 * file columns). The bytes on disk are left as-is — same accepted ceiling as
 * proposals; an orphaned file is never served because the path comes from the
 * row. The external `agreement_url` link (if any) is untouched. */
export async function removePartnerAgreementFileAction(partnerId: string): Promise<void> {
  const user = await requireUser();
  if (!partnerId) return;
  try {
    await db.transaction((tx) =>
      updatePartner(
        tx,
        partnerId,
        {
          agreementFileName: null,
          agreementStoredName: null,
          agreementContentType: null,
          agreementSizeBytes: null,
        },
        user.id,
      ),
    );
  } catch {
    // Partner vanished / lost race — fall through and revalidate.
  }
  revalidatePath(`/partners/${partnerId}`);
}
