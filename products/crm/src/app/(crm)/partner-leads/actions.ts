"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { parseAmountToCentimes } from "@/common/money";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { assignOwnerAction } from "@/lib/record-field-actions";
import { commitPartnerLeadsImport } from "@/modules/partner-leads/import";
import { defaultPipeline } from "@/modules/pipelines/service";
import {
  advancePartnerLeadStatus,
  convertPartnerLead,
  createPartnerLead,
  disqualifyPartnerLead,
  updatePartnerLead,
} from "@/modules/partner-leads/service";
import {
  convertPartnerLeadSchema,
  disqualifyPartnerLeadSchema,
  newPartnerLeadSchema,
} from "@/modules/partner-leads/validation";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { importCsvIntoBrand } from "@/lib/csv-import-action";

/** Create a potential partnership lead from the New form. The creating rep owns
 * it (same rule as a hand-added sales lead). */
export async function createPartnerLeadAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const parsed = newPartnerLeadSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email") || "",
    phone: formData.get("phone") || "",
    hqPhone: formData.get("hqPhone") || "",
    directPhone: formData.get("directPhone") || "",
    jobTitle: formData.get("jobTitle") || "",
    linkedinUrl: formData.get("linkedinUrl") || "",
    company: formData.get("company") || "",
    partnershipNature: formData.get("partnershipNature") || "",
    kind: formData.get("kind") || undefined,
    location: formData.get("location") || "",
    message: formData.get("message") || "",
    source: formData.get("source") || "manual",
  });
  if (!parsed.success) {
    const code = parsed.error.issues[0]?.message;
    return {
      error:
        code === "need_email_or_phone"
          ? "Add a name and at least an email or phone."
          : "Please check the partnership-lead details.",
    };
  }

  const pipeline = await defaultPipeline(db);
  if (!pipeline) return { error: "No default pipeline configured." };

  const parts = parsed.data.name.trim().split(/\s+/);
  const firstName = parts[0] ?? parsed.data.name;
  const lastName = parts.slice(1).join(" ");

  try {
    await db.transaction((tx) =>
      createPartnerLead(tx, {
        firstName,
        lastName,
        email: parsed.data.email ?? null,
        phone: parsed.data.phone ?? null,
        hqPhone: parsed.data.hqPhone ?? null,
        directPhone: parsed.data.directPhone ?? null,
        jobTitle: parsed.data.jobTitle ?? null,
        linkedinUrl: parsed.data.linkedinUrl ?? null,
        companyName: parsed.data.company ?? null,
        brandId: pipeline.brandId,
        source: parsed.data.source,
        sourceDetail: "manual-entry",
        partnershipNature: parsed.data.partnershipNature ?? null,
        kind: parsed.data.kind,
        location: parsed.data.location ?? null,
        message: parsed.data.message ?? null,
        actorUserId: user.id,
        // The rep who adds a partner lead owns it.
        ownerId: user.id,
      }),
    );
  } catch (error) {
    return actionError(error, "Could not create partnership lead");
  }
  revalidatePath("/partner-leads");
  redirect("/partner-leads");
}

/** Mass-import partnership leads from an uploaded CSV (auto-maps columns). */
export async function importPartnerLeadsAction(
  _previous: ActionState & { created?: number; skipped?: number; deduped?: number },
  formData: FormData,
): Promise<ActionState & { created?: number; skipped?: number; deduped?: number }> {
  const user = await requireUser();
  return importCsvIntoBrand(formData, "/partner-leads", (tx, csv) =>
    commitPartnerLeadsImport(tx, csv.rows, csv.mapping, csv.brandId, user.id),
  );
}

/** Move a partner lead between its working statuses: the stage journey's
 * move. A refusal (a lead already converted or disqualified, or a status that
 * is not a working one) comes back as the error, for the journey to put its
 * old stage back. */
export async function advancePartnerLeadStatusAction(formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const partnerLeadId = String(formData.get("partnerLeadId") || "");
  const to = String(formData.get("to") || "");
  if (!partnerLeadId || !to) return { error: "That is not a stage a partnership lead moves to." };
  try {
    await db.transaction((tx) =>
      advancePartnerLeadStatus(tx, {
        partnerLeadId,
        to,
        actorUserId: user.id,
      }),
    );
  } catch (error) {
    return actionError(error, "Could not move the partnership lead.");
  }
  revalidatePath("/partner-leads");
  revalidatePath(`/partner-leads/${partnerLeadId}`);
  return {};
}

/** Edit the kind, the nature of the partnership and the region from the
 * detail page's Edit dialog. Bound with the id so the form posts only these. */
export async function updatePartnerLeadAction(
  partnerLeadId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const partnershipNature = String(formData.get("partnershipNature") ?? "").slice(0, 5000);
  const location = String(formData.get("location") ?? "").trim().slice(0, 200);
  const kindValue = String(formData.get("kind") ?? "");
  // The service refuses a kind that is not on the list.
  const kind = kindValue || undefined;
  try {
    await db.transaction((tx) =>
      updatePartnerLead(tx, partnerLeadId, { partnershipNature, kind, location }, user.id),
    );
  } catch (err) {
    return actionError(err, "Could not save the partnership lead.");
  }
  revalidatePath("/partner-leads");
  revalidatePath(`/partner-leads/${partnerLeadId}`);
  return {};
}

/** The header's owner menu, as on the partner page. */
export async function assignPartnerLeadOwnerAction(partnerLeadId: string, ownerId: string): Promise<ActionState> {
  return assignOwnerAction("/partner-leads", partnerLeadId, ownerId, (tx, owner, actorUserId) =>
    updatePartnerLead(tx, partnerLeadId, { ownerId: owner }, actorUserId),
  );
}

/** Convert a partnership lead into a Partner with its terms (nature, commission,
 * signed agreement). Redirects to the new Partner. */
export async function convertPartnerLeadAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const parsed = convertPartnerLeadSchema.safeParse({
    partnerLeadId: formData.get("partnerLeadId"),
    name: formData.get("name"),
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
  });
  if (!parsed.success) {
    const code = parsed.error.issues[0]?.message;
    return {
      error:
        code === "commission_out_of_range"
          ? "Commission must be a number between 0 and 100."
          : "Please check the partnership terms (a name is required).",
    };
  }

  // A fixed amount per won deal (K3), typed as on any money field, kept in minor units.
  const errors = await getTranslations("partners.form.errors");
  const fixed = parsed.data.commissionKind === "fixed";
  let fixedCentimes: bigint | null = null;
  if (fixed) {
    try {
      fixedCentimes = parseAmountToCentimes(parsed.data.commissionFixedAmount ?? "");
    } catch {
      return { error: errors("commissionFixedAmount") };
    }
  }

  let partnerId: string;
  try {
    partnerId = await db.transaction((tx) =>
      convertPartnerLead(tx, {
        partnerLeadId: parsed.data.partnerLeadId,
        terms: {
          name: parsed.data.name,
          kind: parsed.data.kind,
          partnershipNature: parsed.data.partnershipNature ?? null,
          commissionPct: parsed.data.commissionPct ?? null,
          ...(fixed ? { commissionKind: "fixed" as const, commissionFixedCentimes: fixedCentimes, commissionFixedCurrency: parsed.data.commissionFixedCurrency ?? null } : {}),
          agreementSigned: parsed.data.agreementSigned ?? false,
          agreementSignedAt: parsed.data.agreementSignedAt ?? null,
          agreementUrl: parsed.data.agreementUrl ?? null,
          agreementNotes: parsed.data.agreementNotes ?? null,
        },
        actorUserId: user.id,
      }),
    );
  } catch (error) {
    const code = error instanceof Error ? error.message : "";
    if (code === "commission_fixed_amount_invalid") return { error: errors("commissionFixedAmount") };
    if (code === "commission_fixed_currency_invalid") return { error: errors("commissionFixedCurrency") };
    return actionError(error, "Could not convert partnership lead");
  }
  revalidatePath("/partner-leads");
  revalidatePath("/partners");
  redirect(`/partners/${partnerId}`);
}

/** Disqualify a partnership lead (optional free-text reason), from the stage
 * journey's dialog; a refusal stays on the form. */
export async function disqualifyPartnerLeadAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = disqualifyPartnerLeadSchema.safeParse({
    partnerLeadId: formData.get("partnerLeadId"),
    reason: formData.get("reason") || "",
  });
  if (!parsed.success) return { error: "Could not read which partnership lead to disqualify." };
  try {
    await db.transaction((tx) =>
      disqualifyPartnerLead(tx, {
        partnerLeadId: parsed.data.partnerLeadId,
        reason: parsed.data.reason ?? null,
        actorUserId: user.id,
      }),
    );
  } catch (error) {
    return actionError(error, "Could not disqualify the partnership lead.");
  }
  revalidatePath("/partner-leads");
  revalidatePath(`/partner-leads/${parsed.data.partnerLeadId}`);
  return {};
}
