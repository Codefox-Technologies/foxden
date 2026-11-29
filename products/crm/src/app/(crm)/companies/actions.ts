"use server";

import type { EnrichState } from "@/components/enrich-button";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod/v3";
import { db } from "@/db/client";
import { activeCustomFields, setCustomValues } from "@/modules/custom-fields/service";
import { customFormValues, type CustomColumn } from "@/modules/custom-fields/values";
import { requireAdmin, requireUser } from "@/lib/session";
import { submitOneField } from "@/lib/record-field-actions";
import { findOrCreateCompany } from "@/modules/contacts/service";
import { deleteCompany, fillCompanyBlanks, updateCompany } from "@/modules/companies/service";
import { enrichCompany } from "@/modules/integrations/lusha/company";
import { refreshBrandKit } from "@/modules/brand-kit/service";
import { companyUpdateSchema, siteInputSchema } from "@/modules/companies/validation";
import {
  addSiteContact,
  createSite,
  deleteSite,
  removeSiteContact,
  updateSite,
} from "@/modules/companies/sites";
import type { RefusedRow } from "@/modules/capture/csv";
import { makeCsvActions, type CsvPreviewState } from "@/lib/csv-import-action";
import {
  commitCompanyImport,
  guessCompanyMapping,
  previewCompanyImport,
  type CompanyCsvField,
  type CompanyRowPreview,
} from "@/modules/companies/csv";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { enforceRequired } from "@/modules/data-model/required";

/**
 * Enrich a company from Lusha (fills blank website/phone/LinkedIn/industry/size/
 * location). Costs Lusha credits, so it's a deliberate click. Fill-blanks only.
 */
export async function enrichCompanyAction(
  companyId: string,
  _prev: EnrichState,
  _formData: FormData,
): Promise<EnrichState> {
  const user = await requireUser();
  const res = await enrichCompany({ companyId, actorUserId: user.id });
  if (!res.ok) {
    const messages: Record<typeof res.reason, string> = {
      no_company: "Company not found.",
      no_identity: "Not enough to search Lusha; add the company's website or name.",
      not_found: "No match found in Lusha for this company.",
      not_configured: "Lusha isn't configured (set LUSHA_API_KEY).",
      rate_limited: "Lusha rate limit reached: try again in a minute.",
      auth: "Lusha rejected the API key.",
      error: res.detail ? `Lusha error: ${res.detail}` : "Lusha request failed.",
    };
    return { status: res.reason === "not_found" ? "empty" : "error", message: messages[res.reason] };
  }
  revalidatePath(`/companies/${companyId}`);
  revalidatePath("/companies");
  const credits = `${res.creditsCharged} credit${res.creditsCharged === 1 ? "" : "s"}`;
  if (res.filled.length === 0) {
    return { status: "empty", message: `Already complete: no new fields · ${credits}` };
  }
  return { status: "ok", message: `Filled ${res.filled.join(", ")} · ${credits}` };
}

export interface BrandKitState {
  status?: "ok" | "error";
  message?: string;
}

/** (Re-)scrape the company's website into its brand kit. Free — no vendor credits. */
export async function refreshBrandKitAction(
  companyId: string,
  _prev: BrandKitState,
  _formData: FormData,
): Promise<BrandKitState> {
  const user = await requireUser();
  const res = await refreshBrandKit({ companyId, actorUserId: user.id });
  if (!res.ok) {
    const messages: Record<typeof res.reason, string> = {
      no_company: "Company not found.",
      no_website: "Add the company's website first: the kit is read from it, and its people's email addresses did not give one.",
      unsafe_host: "That website address can't be fetched.",
      unreachable: "Couldn't reach the website: check the address or try again.",
      error: res.detail ? `Scrape failed: ${res.detail}` : "Scrape failed.",
    };
    if (res.websiteFromPeople) revalidatePath(`/companies/${companyId}`);
    return { status: "error", message: res.websiteFromPeople ? `Website set to ${res.websiteFromPeople} from its people's email addresses, but the site could not be read.` : messages[res.reason] };
  }
  revalidatePath(`/companies/${companyId}`);
  const bits = [
    res.kit.logo.mark || res.kit.logo.hotlink ? "logo" : null,
    res.kit.colors.palette.length ? `${res.kit.colors.palette.length} colors` : null,
    res.kit.fonts.length ? `${res.kit.fonts.length} fonts` : null,
  ].filter(Boolean);
  const from = res.websiteFromPeople ? `Website set to ${res.websiteFromPeople} from its people's email addresses. ` : "";
  return { status: "ok", message: from + (bits.length ? `Scraped ${bits.join(", ")}.` : "Scraped: the site exposes no visual identity.") };
}

const companySchema = z.object({
  name: z.string().trim().min(1, "Company name is required").max(200),
  website: z.string().trim().max(500).optional(),
});

/** The company fields a form posted; a field it did not draw stays undefined. */
function companyFormPatch(formData: FormData) {
  const get = (k: string) => (formData.get(k) !== null ? String(formData.get(k)) : undefined);
  return {
    name: get("name"),
    website: get("website"),
    phone: get("phone"),
    notes: get("notes"),
    linkedinUrl: get("linkedinUrl"),
    vertical: get("vertical"),
    location: get("location"),
    // Enum: a blank "—" selection means "leave unchanged" (it can't be ""), so
    // send undefined. The FK ids below keep "" so they can clear to null.
    companySize: formData.get("companySize") ? String(formData.get("companySize")) : undefined,
    accountOwnerId: get("accountOwnerId"),
    primaryContactId: get("primaryContactId"),
    decisionMakerId: get("decisionMakerId"),
  };
}

export async function createCompanyAction(
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const parsed = companySchema.safeParse({
    name: formData.get("name"),
    website: formData.get("website") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const custom = customFormValues(formData, await activeCustomFields(db, "company"));
  const more = companyUpdateSchema.safeParse(companyFormPatch(formData));
  if (!more.success) return { error: more.error.issues[0]?.message ?? "Invalid input" };
  const { name: _name, website: _website, ...extra } = more.data;

  try {
    await db.transaction(async (tx) => {
      const id = await findOrCreateCompany(tx, parsed.data.name, { website: parsed.data.website });
      // A name already held finds that company: the form's values fill its
      // blanks and never overwrite, as an import does (Corwin).
      await setCustomValues(tx, { entity: "company", recordId: id, values: custom, actorUserId: user.id, onlyBlank: true });
      // The rest of what the form asked for because it is required (Corwin).
      await fillCompanyBlanks(tx, id, extra, user.id);
      await enforceRequired(tx, "company", id);
    });
  } catch (err) {
    return actionError(err, "Could not create company");
  }
  revalidatePath("/companies");
  redirect("/companies");
}

export async function updateCompanyAction(
  companyId: string,
  _previous: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const parsed = companyUpdateSchema.safeParse(companyFormPatch(formData));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };

  try {
    await db.transaction(async (tx) => {
      await updateCompany(tx, companyId, parsed.data, user.id);
      await enforceRequired(tx, "company", companyId, parsed.data);
    });
  } catch (err) {
    return actionError(err, "Update failed");
  }
  revalidatePath(`/companies/${companyId}`);
  revalidatePath("/companies");
  return {};
}

/** The fields the record page's Fields card and the list's Region cell edit in place (Corwin). */
const COMPANY_INLINE_FIELDS = ["name", "website", "phone", "linkedinUrl", "location"] as const;

/** One company field from the Fields card, alone, through the same update and checks as Edit. */
export async function patchCompanyFieldAction(companyId: string, field: (typeof COMPANY_INLINE_FIELDS)[number], value: string): Promise<ActionState> {
  if (!COMPANY_INLINE_FIELDS.includes(field)) return { error: "Invalid field" };
  return submitOneField(updateCompanyAction, companyId, field, value);
}

/** The header's owner menu, as on the lead and opportunity pages: the account
 *  owner alone, through the same update as Edit. */
export async function assignCompanyOwnerAction(companyId: string, ownerId: string): Promise<ActionState> {
  return submitOneField(updateCompanyAction, companyId, "accountOwnerId", ownerId);
}

const companyCsv = makeCsvActions<CompanyCsvField, CompanyRowPreview, Exclude<CompanyCsvCommitResult, { error: string }>>({
  entity: "company",
  guess: guessCompanyMapping,
  preview: previewCompanyImport,
  commit: commitCompanyImport,
  path: "/companies",
});

type CompanyCsvPreviewResult = CsvPreviewState<CompanyCsvField, CompanyRowPreview>;

export async function previewCompanyCsvAction(
  formData: FormData,
): Promise<CompanyCsvPreviewResult> {
  return companyCsv.preview(formData);
}

export async function remapCompanyCsvAction(
  csvText: string,
  mapping: (CompanyCsvField | CustomColumn)[],
): Promise<CompanyCsvPreviewResult> {
  return companyCsv.remap(csvText, mapping);
}

type CompanyCsvCommitResult =
  | { created: number; merged: number; skipped: number; refused: RefusedRow[] }
  | { error: string };

export async function commitCompanyCsvAction(
  csvText: string,
  mapping: (CompanyCsvField | CustomColumn)[],
): Promise<CompanyCsvCommitResult> {
  return companyCsv.commit(csvText, mapping);
}

/** Revalidate everything a site change is visible on: the company page it lives
 *  on, and the detail page of whoever was attached or detached. */
function revalidateSite(companyId: string, contactId?: string) {
  revalidatePath(`/companies/${companyId}`);
  if (contactId) revalidatePath(`/contacts/${contactId}`);
}

export async function createSiteAction(
  companyId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const parsed = siteInputSchema.safeParse({
    name: String(formData.get("name") ?? ""),
    address: String(formData.get("address") ?? ""),
    location: String(formData.get("location") ?? ""),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  try {
    await db.transaction((tx) => createSite(tx, { ...parsed.data, companyId }, user.id));
  } catch (err) {
    return actionError(err, "Could not add that site.");
  }
  revalidateSite(companyId);
  return {};
}

/** A site's name, address and region, from its Edit dialog. */
export async function updateSiteAction(
  companyId: string,
  siteId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const parsed = siteInputSchema.safeParse({
    name: String(formData.get("name") ?? ""),
    address: String(formData.get("address") ?? ""),
    location: String(formData.get("location") ?? ""),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  try {
    await db.transaction((tx) => updateSite(tx, siteId, parsed.data, user.id));
  } catch (err) {
    return actionError(err, "Update failed");
  }
  revalidateSite(companyId);
  return {};
}

export async function deleteSiteAction(companyId: string, siteId: string): Promise<void> {
  const user = await requireUser();
  await db.transaction((tx) => deleteSite(tx, siteId, user.id));
  revalidateSite(companyId);
}

export async function addSiteContactAction(
  companyId: string,
  siteId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const contactId = String(formData.get("contactId") ?? "");
  if (!contactId) return { error: "Pick someone to add." };
  try {
    await db.transaction((tx) =>
      addSiteContact(tx, { siteId, contactId, actorUserId: user.id }),
    );
  } catch (err) {
    return actionError(err, "Could not add that person to the site.");
  }
  revalidateSite(companyId, contactId);
  return {};
}

export async function removeSiteContactAction(
  companyId: string,
  siteId: string,
  contactId: string,
): Promise<void> {
  const user = await requireUser();
  await db.transaction((tx) => removeSiteContact(tx, { siteId, contactId, actorUserId: user.id }));
  revalidateSite(companyId, contactId);
}

/** Delete a company nothing stands on (managers only, as an opportunity's Delete is); a refusal comes back as words. */
export async function deleteCompanyAction(companyId: string): Promise<{ error?: string }> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => deleteCompany(tx, { companyId, actorUserId: admin.id }));
  } catch (err) {
    return actionError(err, "Could not delete the company.");
  }
  revalidatePath("/companies");
  redirect("/companies");
}
