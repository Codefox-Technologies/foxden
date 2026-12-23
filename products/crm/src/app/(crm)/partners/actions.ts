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
  deduped?: number;
}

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
 * Returns a refusal rather than swallowing it: the page re-reads every field, so a silent one loses the
 * other edits.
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
    const field = parsed.error.issues[0]?.path[0];
    const known = ["name", "commissionPct", "agreementUrl", "agreementNotes", "paymentNotes", "partnershipNature", "notes", "location", "paymentReference"];
    return { error: t(typeof field === "string" && known.includes(field) ? field : "generic") };
  }
  // Typed as on any money field, kept in minor units.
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
    // A fixed amount without an amount or a currency of the instance's is told; a vanished partner (a lost
    // race) falls through and revalidates.
    const code = err instanceof Error ? err.message : "";
    if (code === "commission_fixed_amount_invalid" || code === "commission_fixed_currency_invalid") {
      return { error: (await getTranslations("partners.form.errors"))(code === "commission_fixed_amount_invalid" ? "commissionFixedAmount" : "commissionFixedCurrency") };
    }
  }
  revalidatePath("/partners");
  revalidatePath(`/partners/${partnerId}`);
  return {};
}

export async function assignPartnerOwnerAction(partnerId: string, ownerId: string): Promise<ActionState> {
  return assignOwnerAction("/partners", partnerId, ownerId, (tx, owner, actorUserId) =>
    updatePartner(tx, partnerId, { ownerId: owner }, actorUserId),
  );
}

const ENTITY_PATH: Record<AttributableEntity, string> = {
  lead: "leads",
  contact: "contacts",
  company: "companies",
  deal: "deals",
};

/**
 * Any signed-in user may set attribution; the service audits it. Refusals are returned: one can depend on
 * the deal's own state, not only on the option chosen.
 */
export async function setPartnerAttributionAction(
  entity: AttributableEntity,
  entityId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  // Bound on core pages the proxy never matches, so this action outlives its card when the module is off.
  // The rest of this file posts to `/partners/*`, which the proxy refuses.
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
    // An unrecognised failure is a lost race or a bug: say the general thing.
    return { error: t(known.includes(code) ? code : "generic") };
  }
  revalidatePath(`/${ENTITY_PATH[entity]}/${entityId}`);
  return {};
}

/**
 * The bytes on disk stay, and are never served because the path comes from the row. The external
 * `agreement_url` is untouched.
 */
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
    // Partner vanished or lost race: fall through and revalidate.
  }
  revalidatePath(`/partners/${partnerId}`);
}
