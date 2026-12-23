"use server";

import { eq, inArray } from "drizzle-orm";
import { z } from "zod/v3";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db/client";
import { activeCustomFields, setCustomValues } from "@/modules/custom-fields/service";
import { customFormValues, mapCustomHeaders } from "@/modules/custom-fields/values";
import { leads } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { assignOwnerAction } from "@/lib/record-field-actions";
import { features } from "@/config/env";
import { findOrCreateCompany, updateContact } from "@/modules/contacts/service";
import { contactPatchFromForm, contactUpdateSchema } from "@/modules/contacts/validation";
import { dealInputSchema } from "@/modules/deals/validation";
import { commitLeadsImport } from "@/modules/leads/import";
import { logLeadComm } from "@/modules/leads/log-comm";
import { DuplicateContactError, type SkippedDuplicate } from "@/modules/contacts/dedup";
import { REASON_LABEL } from "@/components/skipped-duplicates";
import { bulkEnrichContacts } from "@/modules/integrations/lusha/bulk";
import { bulkAssignLeads, bulkMoveLeads, type BulkResult } from "@/modules/bulk/service";
import {
  advanceLeadStatus,
  assignLead,
  createInboundLead,
  deleteLead,
  disqualifyLead,
  qualifyLead,
  reopenLead,
  updateLead,
  type LeadWorkingStage,
  type ReopenStage,
} from "@/modules/leads/service";
import { disqualifyLeadSchema, newLeadSchema, splitLeadContactPatch } from "@/modules/leads/validation";
import { dropOutLead, recordDiscoveryHappened } from "@/modules/meetings/service";
import { sendAgentFeedback } from "@/modules/outbound-agents/service";
import { addBusinessDays, parseBusinessInstant } from "@/common/business-days";
import { createTask } from "@/modules/tasks/service";
import { renameLead } from "@/modules/leads/noun";
import { getSettings, leadSourceRefusal, offeredOption } from "@/modules/settings/registry";
import { defaultPipeline } from "@/modules/pipelines/service";
import { createPartnerLeadFromLead } from "@/modules/partner-leads/service";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { importCsvIntoBrand } from "@/lib/csv-import-action";
import { formValues } from "@/lib/form-values";
import { enforceRequired, RequiredFieldsError, type MissingField } from "@/modules/data-model/required";

export type LeadActionState = ActionState<{
  duplicate?: { contactId: string; name: string; reason: string };
  /**
   * Echoed back on a refusal only: React 19 resets the form on every submit, and the fields' `defaultValue`
   * restores from this (`lib/form-values`).
   */
  values?: Record<string, string>;
}>;

export async function logLeadCommAction(
  _previous: LeadActionState,
  formData: FormData,
): Promise<LeadActionState> {
  const user = await requireUser();
  const leadId = String(formData.get("leadId") || "");
  if (!leadId) return { error: "Write something first." };
  // The next touch falls on a working day.
  const followUpTitle = String(formData.get("followUpTitle") || "").trim().slice(0, 300);
  const followUpDays = Math.min(90, Math.max(0, Math.trunc(Number(formData.get("followUpDays") || 1)) || 0));
  try {
    await db.transaction(async (tx) => {
      await logLeadComm(tx, {
        leadId,
        channel: String(formData.get("channel") || "note"),
        body: String(formData.get("body") || ""),
        outcome: String(formData.get("outcome") || ""),
        direction: formData.get("direction") === "reply" ? "reply" : "sent",
        actorUserId: user.id,
      });
      if (!followUpTitle) return;
      const [lead] = await tx.select({ contactId: leads.contactId }).from(leads).where(eq(leads.id, leadId)).limit(1);
      if (!lead) return;
      await createTask(tx, {
        title: followUpTitle,
        contactId: lead.contactId,
        ownerId: user.id,
        createdBy: user.id,
        dueAt: addBusinessDays(new Date(), followUpDays),
      });
    });
  } catch (err) {
    return actionError(err, "Could not log that.");
  }
  revalidatePath(`/leads/${leadId}`);
  return {};
}

/** Fanned out to the worker, staggered so a big batch respects Lusha's rate limit. */
export async function bulkEnrichLeadsAction(formData: FormData): Promise<{ message: string }> {
  const user = await requireUser();
  const leadIds = formData.getAll("leadId").map(String).filter(Boolean);
  if (leadIds.length === 0) return { message: "" };
  const rows = await db
    .select({ contactId: leads.contactId })
    .from(leads)
    .where(inArray(leads.id, leadIds));
  const contactIds = [...new Set(rows.map((r) => r.contactId))];
  const res = await bulkEnrichContacts({ contactIds, actorUserId: user.id });
  revalidatePath("/leads");
  const parts = [`${res.queued} queued`];
  if (res.duplicates) parts.push(`${res.duplicates} already queued today`);
  if (res.capped) parts.push("capped at 200 per run");
  return { message: `${parts.join(" · ")}; they'll fill in over the next few minutes.` };
}

/**
 * Silently no-ops on a lost race or a terminal lead; a stage that needs a blank required field comes back
 * with the fields to fill in.
 */
export async function advanceLeadStatusAction(formData: FormData): Promise<RequiredRefusal> {
  const user = await requireUser();
  const leadId = String(formData.get("leadId") || "");
  const to = String(formData.get("to") || "");
  // The service holds `to` to the lead stage list (an admin's own stages are working stages too).
  if (!leadId || !to) return {};
  // Anything but the stage bar's answer (a forward move, a form posted without script) is no answer.
  const answer = formData.get("earlierMoveWasMistake");
  const earlierMoveWasMistake = answer === "true" ? true : answer === "false" ? false : null;
  try {
    await db.transaction(async (tx) => {
      await advanceLeadStatus(tx, { leadId, to: to as LeadWorkingStage, actorUserId: user.id, earlierMoveWasMistake });
      await enforceRequired(tx, "lead", leadId);
    });
  } catch (err) {
    if (err instanceof RequiredFieldsError) return { error: err.message, missing: err.missing };
    // Terminal lead or lost race: fall through and revalidate.
  }
  revalidatePath("/leads");
  revalidatePath(`/leads/${leadId}`);
  // The discovery stages are the Opportunities board's first columns.
  revalidatePath("/deals");
  return {};
}

type RequiredRefusal = { error?: string; missing?: MissingField[] };

/**
 * Writes the Sat meeting and moves the lead (`recordDiscoveryHappened`): a company counts as sat only
 * through a Sat meeting. Posted without script, the bar moves the lead with no day and no Sat meeting.
 */
export async function discoverySatAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const leadId = String(formData.get("leadId") || "");
  const happenedAt = parseBusinessInstant(String(formData.get("meetingHappenedOn") ?? ""), "start");
  if (!leadId || !happenedAt) return { error: "Give the date the meeting happened." };
  try {
    await db.transaction(async (tx) => {
      await recordDiscoveryHappened(tx, { leadId, happenedAt, actorUserId: user.id });
      await enforceRequired(tx, "lead", leadId);
    });
  } catch (err) {
    return actionError(err, "Could not move the lead.");
  }
  revalidatePath("/leads");
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/deals");
  return { ok: true };
}

/** An empty value unassigns, back to the shared inbox. */
export async function assignLeadAction(leadId: string, ownerId: string): Promise<{ error?: string }> {
  return assignOwnerAction("/leads", leadId, ownerId, (tx, owner, actorUserId) =>
    assignLead(tx, { leadId, ownerId: owner, actorUserId }),
  );
}

/**
 * Person fields go to the CONTACT; Lead Source / Vertical / Company Size go to the LEAD, whose own columns
 * the page, the export and MCP read. One transaction.
 */
export async function updateLeadContactAction(
  contactId: string,
  leadId: string,
  _previous: LeadActionState,
  formData: FormData,
): Promise<LeadActionState> {
  const user = await requireUser();
  const parsed = contactUpdateSchema.safeParse(contactPatchFromForm(formData));
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  }
  const { contactPatch, leadPatch, companyName } = splitLeadContactPatch(parsed.data);
  try {
    await db.transaction(async (tx) => {
      await updateContact(tx, contactId, contactPatch, user.id, { attributeHistory: true });
      // Blank detaches; a new name becomes a company, as in `updateContact`.
      const companyId =
        companyName === undefined
          ? undefined
          : companyName
            ? await findOrCreateCompany(tx, companyName)
            : null;
      const patch = { ...leadPatch, ...(companyId !== undefined ? { companyId } : {}) };
      await updateLead(tx, leadId, patch, user.id);
      // The Edit form sends every field it shows, so each is checked.
      await enforceRequired(tx, "contact", contactId, contactPatch);
      await enforceRequired(tx, "lead", leadId, patch);
    });
  } catch (err) {
    return actionError(err, "Update failed");
  }
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  revalidatePath(`/contacts/${contactId}`);
  return {};
}

/** These live on the lead and diverge from the contact's own copy (see updateLeadContactAction). */
const LEAD_INLINE_FIELDS = ["leadSource", "vertical", "companySize", "location"] as const;
type LeadInlineField = (typeof LEAD_INLINE_FIELDS)[number];

/**
 * Length checks only. Lead Source and Company Size are checked against the instance's lists in the action
 * below: a `z.enum` here would refuse options the dropdown offers.
 */
const leadFieldSchema = z.object({
  leadSource: z.string().max(40).optional(),
  companySize: z.string().max(40).optional(),
  vertical: z.string().max(200).optional(),
  location: z.string().max(200).optional(),
});

export async function patchLeadFieldAction(
  leadId: string,
  field: LeadInlineField,
  value: string,
): Promise<{ error?: string }> {
  const user = await requireUser();
  if (!LEAD_INLINE_FIELDS.includes(field)) return { error: "Invalid field" };
  // "" clears (updateLead maps it to null); any other value must pass the same checks as the contact and
  // company patches.
  if (value !== "") {
    const parsed = leadFieldSchema.safeParse({ [field]: value.trim() });
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
    if (field === "leadSource" || field === "companySize") {
      const settings = await getSettings(db);
      const offered =
        field === "leadSource"
          ? offeredOption(settings.leadSources, value.trim())
          : offeredOption(settings.companySizes, value.trim());
      // Reachable when Settings changed under an open page, so the sentence names the list and says to reload.
      if (!offered) {
        return {
          error:
            field === "leadSource"
              ? `${leadSourceRefusal(value.trim(), settings.leadSources, settings.leadNoun)} Reload the page for the current list.`
              : "That is not one of this workspace's company sizes; reload the page for the current list.",
        };
      }
    }
  }
  const patch: Partial<Record<LeadInlineField, string>> = { [field]: value.trim().slice(0, 200) };
  try {
    await db.transaction(async (tx) => {
      await updateLead(tx, leadId, patch, user.id);
      await enforceRequired(tx, "lead", leadId, [field]);
    });
  } catch (err) {
    return actionError(err, "Update failed");
  }
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  return {};
}

/**
 * The company by name (found or made), the vertical and region, and the lead's own fields, in one
 * transaction, checked as an edit of those fields. The popup then makes the move again.
 */
export async function fillLeadFieldsAction(leadId: string, formData: FormData): Promise<{ error?: string }> {
  const user = await requireUser();
  const text = (key: string) => (formData.get(key) === null ? undefined : String(formData.get(key)).trim().slice(0, 200));
  const custom = customFormValues(formData, await activeCustomFields(db, "lead"));
  try {
    await db.transaction(async (tx) => {
      const companyName = text("companyName");
      const patch = {
        vertical: text("vertical"),
        location: text("location"),
        ...(companyName === undefined ? {} : { companyId: companyName ? await findOrCreateCompany(tx, companyName) : null }),
      };
      if (Object.values(patch).some((v) => v !== undefined)) await updateLead(tx, leadId, patch, user.id);
      await setCustomValues(tx, { entity: "lead", recordId: leadId, values: custom, actorUserId: user.id });
      await enforceRequired(tx, "lead", leadId, { ...patch, ...custom });
    });
  } catch (err) {
    return actionError(err, "Update failed");
  }
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  return {};
}

type ImportLeadsState = LeadActionState & {
  created?: number;
  merged?: number;
  skipped?: number;
  skippedDuplicates?: SkippedDuplicate[];
  filled?: number;
};

export async function importLeadsAction(
  _previous: ImportLeadsState,
  formData: FormData,
): Promise<ImportLeadsState> {
  const user = await requireUser();
  return importCsvIntoBrand(formData, "/leads", async (tx, csv) => {
    const fields = await activeCustomFields(tx, "lead");
    // "When someone is already here": skip them, or fill their blanks.
    const onDuplicate = formData.get("onDuplicate") === "fill_blanks" ? "fill_blanks" : "skip";
    return commitLeadsImport(tx, csv.rows, mapCustomHeaders(csv.headers, csv.mapping, fields), csv.brandId, user.id, fields, onDuplicate);
  });
}

/**
 * The contact comes from the lead itself (qualifyLead re-derives it under lock), so a tampered hidden
 * field can't retarget the deal. `target` is an open opportunity's id to join, or "new"; each `bring` is
 * another lead to put on the same one.
 */
export async function qualifyLeadAction(
  _previous: LeadActionState,
  formData: FormData,
): Promise<LeadActionState> {
  const user = await requireUser();
  // A refusal returns, so it has to bring the form's values back with it.
  const values = formValues(formData);
  const leadId = String(formData.get("leadId") || "");
  if (!leadId) return { error: renameLead("Missing lead", (await getSettings(db)).leadNoun), values };
  const target = String(formData.get("target") || "new");
  const bringLeadIds = formData.getAll("bring").map(String).filter(Boolean);
  if (target !== "new") {
    try {
      await db.transaction(async (tx) => {
        await qualifyLead(tx, { leadId, dealId: target, bringLeadIds, actorUserId: user.id });
        await enforceRequired(tx, "lead", leadId);
      });
    } catch (error) {
      return { ...actionError(error, "Could not add them to the opportunity"), values };
    }
    revalidatePath("/leads");
    return redirect(`/deals/${target}`);
  }
  const companyName = String(formData.get("company") || "").trim() || undefined;

  const parsed = dealInputSchema.safeParse({
    title: formData.get("title"),
    pipelineId: formData.get("pipelineId"),
    stageId: formData.get("stageId") || undefined,
    contactId: formData.get("contactId"),
    value: formData.get("value") || undefined,
    // Blank means the instance's default, which createDeal resolves. Never name a currency here.
    currency: formData.get("currency") || undefined,
    ownerId: formData.get("ownerId") || undefined,
    expectedClose: formData.get("expectedClose") || "",
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Invalid deal details", values };
  }

  let dealId: string;
  try {
    dealId = await db.transaction(async (tx) => {
      const id = await qualifyLead(tx, { leadId, deal: parsed.data, companyName, newOpportunity: true, bringLeadIds, actorUserId: user.id });
      // A conversion is checked as the lead at Converted and the opportunity it makes.
      await enforceRequired(tx, "lead", leadId);
      await enforceRequired(tx, "deal", id);
      return id;
    });
  } catch (error) {
    return { ...actionError(error, "Could not qualify lead"), values };
  }
  revalidatePath("/leads");
  redirect(`/deals/${dealId}`);
}

/**
 * A Yes with its day writes a Sat meeting before the lead drops out, so the company counts as sat
 * (`dropOutLead`).
 */
export async function disqualifyLeadAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = disqualifyLeadSchema.safeParse({
    leadId: formData.get("leadId"),
    reason: formData.get("reason") || "",
    reasonCode: formData.get("reasonCode") || "",
  });
  if (!parsed.success) return { error: "Choose one of the reasons offered." };
  let discoveryHappenedAt: Date | null = null;
  if (formData.get("discoveryHappened") === "yes") {
    discoveryHappenedAt = parseBusinessInstant(String(formData.get("discoveryHappenedOn") ?? ""), "start") ?? null;
    if (!discoveryHappenedAt) return { error: "Give the date the meeting happened." };
  }
  try {
    await db.transaction((tx) =>
      dropOutLead(tx, {
        leadId: parsed.data.leadId,
        reason: parsed.data.reason ?? null,
        reasonCode: parsed.data.reasonCode ?? null,
        discoveryHappenedAt,
        actorUserId: user.id,
      }),
    );
  } catch (err) {
    return actionError(err, "Could not disqualify the lead.");
  }
  revalidatePath("/leads");
  revalidatePath(`/leads/${parsed.data.leadId}`);
  revalidatePath("/deals");
  return { ok: true };
}

/**
 * The service `reopen_lead` calls: its reason must be one that can reopen, a do-not-call contact stays
 * closed, and the stage's required fields hold.
 */
export async function reopenLeadAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const leadId = String(formData.get("leadId") ?? "");
  const to = String(formData.get("to") ?? "") || undefined;
  try {
    await db.transaction(async (tx) => {
      await reopenLead(tx, { leadId, reason: String(formData.get("reason") ?? ""), to: to as ReopenStage | undefined, actorUserId: user.id });
      await enforceRequired(tx, "lead", leadId);
    });
  } catch (err) {
    return actionError(err, "Could not reopen the lead.");
  }
  revalidatePath("/leads");
  revalidatePath(`/leads/${leadId}`);
  return { ok: true };
}

/** Each under its own guard, so a converted lead is skipped rather than failing the batch. */
export async function bulkDisqualifyLeadsAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const leadIds = formData.getAll("leadId").map(String).filter(Boolean);
  const parsedCode = disqualifyLeadSchema.shape.reasonCode.safeParse(
    formData.get("reasonCode") || "",
  );
  const reasonCode = parsedCode.success ? (parsedCode.data ?? null) : null;
  if (leadIds.length === 0) return;

  await db.transaction(async (tx) => {
    for (const leadId of leadIds) {
      try {
        await disqualifyLead(tx, { leadId, reasonCode, actorUserId: user.id });
      } catch {
        // Converted or vanished lead: skip it, keep the batch going.
      }
    }
  });
  revalidatePath("/leads");
}

/** Each through `assignLead` (empty = back to the shared inbox). */
export async function bulkAssignLeadsAction(leadIds: string[], ownerId: string): Promise<BulkResult | { error: string }> {
  const user = await requireUser();
  try {
    const result = await db.transaction((tx) => bulkAssignLeads(tx, { leadIds, ownerId: ownerId || null, actorUserId: user.id }));
    revalidatePath("/leads");
    return result;
  } catch (err) {
    return actionError(err, "Could not change the owner.");
  }
}

/** Each lead through the stepper's move and the stage's required fields. */
export async function bulkMoveLeadsAction(leadIds: string[], to: string): Promise<BulkResult | { error: string }> {
  const user = await requireUser();
  try {
    const result = await db.transaction((tx) => bulkMoveLeads(tx, { leadIds, to: to as LeadWorkingStage, actorUserId: user.id }));
    revalidatePath("/leads");
    revalidatePath("/deals");
    return result;
  } catch (err) {
    return actionError(err, "Could not move the leads.");
  }
}

/** Each through `deleteLead`, so a converted lead is skipped rather than failing the batch. */
export async function bulkDeleteLeadsAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const leadIds = formData.getAll("leadId").map(String).filter(Boolean);
  if (leadIds.length === 0) return;
  await db.transaction(async (tx) => {
    for (const leadId of leadIds) {
      try {
        await tx.transaction((sp) => deleteLead(sp, { leadId, actorUserId: user.id }));
      } catch {
        // Converted or vanished lead: skip it, keep the batch going.
      }
    }
  });
  revalidatePath("/leads");
  revalidatePath("/contacts");
}

export async function createLeadAction(
  _previous: LeadActionState,
  formData: FormData,
): Promise<LeadActionState> {
  const user = await requireUser();
  // Every exit below this line is a refusal and has to carry the submission back, or React's form reset
  // empties the fields.
  const values = formValues(formData);
  // Read before the first refusal, which names the record in this instance's word.
  const options = await getSettings(db);
  const parsed = newLeadSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email") || "",
    phone: formData.get("phone") || "",
    hqPhone: formData.get("hqPhone") || "",
    directPhone: formData.get("directPhone") || "",
    jobTitle: formData.get("jobTitle") || "",
    linkedinUrl: formData.get("linkedinUrl") || "",
    company: formData.get("company") || "",
    leadSource: formData.get("leadSource") || "",
    vertical: formData.get("vertical") || "",
    companySize: formData.get("companySize") || "",
    location: formData.get("location") || "",
    message: formData.get("message") || "",
    source: formData.get("source") || "manual",
  });
  if (!parsed.success) {
    const code = parsed.error.issues[0]?.message;
    return {
      error:
        code === "need_email_or_phone"
          ? "Add a name and at least an email, a mobile, the HQ / switchboard number, or the company."
          : renameLead("Please check the lead details.", options.leadNoun),
      values,
    };
  }

  // Closed on the list the dropdown was drawn from, even before an admin has saved one: anything else was
  // hand-crafted or drawn from an older list. `createInboundLead` checks the lead source again, on the saved
  // list.
  if (!offeredOption(options.leadSources, parsed.data.leadSource)) {
    return { error: leadSourceRefusal(parsed.data.leadSource ?? "", options.leadSources, options.leadNoun), values };
  }
  if (!offeredOption(options.companySizes, parsed.data.companySize)) {
    return { error: renameLead("Please check the lead details.", options.leadNoun), values };
  }

  const pipeline = await defaultPipeline(db);
  if (!pipeline) return { error: "No default pipeline configured.", values };

  const parts = parsed.data.name.trim().split(/\s+/);
  const firstName = parts[0] ?? parsed.data.name;
  const lastName = parts.slice(1).join(" ");
  const createAnyway = formData.get("createAnyway") === "on";

  // Saved in the lead's transaction, so a refused value saves nothing.
  const custom = customFormValues(formData, await activeCustomFields(db, "lead"));

  try {
    await db.transaction(async (tx) => {
      const { leadId, contactId, createdLead } = await createInboundLead(tx, {
        firstName,
        lastName,
        email: parsed.data.email ?? null,
        phone: parsed.data.phone ?? null,
        hqPhone: parsed.data.hqPhone ?? null,
        directPhone: parsed.data.directPhone ?? null,
        jobTitle: parsed.data.jobTitle ?? null,
        linkedinUrl: parsed.data.linkedinUrl ?? null,
        companyName: parsed.data.company ?? null,
        leadSource: parsed.data.leadSource ?? null,
        vertical: parsed.data.vertical ?? null,
        companySize: parsed.data.companySize ?? null,
        location: parsed.data.location ?? null,
        brandId: pipeline.brandId,
        source: parsed.data.source,
        sourceDetail: "manual-entry",
        message: parsed.data.message ?? null,
        actorUserId: user.id,
        // A rep who adds a lead by hand owns it, not the shared inbox.
        ownerId: user.id,
        attributeHistory: true,
        // Refuse a person we already hold, unless the rep ticked "create anyway".
        onDuplicate: "reject",
        allowDuplicate: createAnyway,
      });
      await setCustomValues(tx, { entity: "lead", recordId: leadId, values: custom, actorUserId: user.id });
      // A repeat folds onto the lead already open, which this form did not make.
      if (createdLead) {
        await enforceRequired(tx, "lead", leadId);
        await enforceRequired(tx, "contact", contactId);
      }
    });
  } catch (error) {
    if (error instanceof DuplicateContactError) {
      return {
        // The form's one live region, so the reason is said in words.
        error: `${error.match.name} already exists (${REASON_LABEL[error.match.reason]}).`,
        duplicate: {
          contactId: error.match.contactId,
          name: error.match.name,
          reason: error.match.reason,
        },
        values,
      };
    }
    return { ...actionError(error, renameLead("Could not create lead", options.leadNoun)), values };
  }
  revalidatePath("/leads");
  // The company page's Add person goes back to the company; nothing else may name a destination.
  const next = String(formData.get("next") ?? "");
  if (/^\/companies\/[\w-]+$/.test(next)) {
    revalidatePath(next);
    redirect(next);
  }
  redirect("/leads");
}

/**
 * Reuses the lead's own contact and company, so no duplicate contact is made. The acting rep owns the new
 * partner lead.
 */
export async function addLeadAsPartnerLeadAction(
  leadId: string,
  formData: FormData,
): Promise<void> {
  // A server action is addressable by its id even with the module off, and this one writes a row whose only
  // home is `/partner-leads`.
  if (!features.module("partners")) return;
  const user = await requireUser();
  if (!leadId) return;
  const partnershipNature = String(formData.get("partnershipNature") ?? "");

  let partnerLeadId: string;
  try {
    const r = await db.transaction((tx) => createPartnerLeadFromLead(tx, { leadId, partnershipNature, actorUserId: user.id }));
    if (!r) return;
    partnerLeadId = r.partnerLeadId;
  } catch {
    revalidatePath(`/leads/${leadId}`);
    return;
  }
  revalidatePath("/partner-leads");
  redirect(`/partner-leads/${partnerLeadId}`);
}

/**
 * Removes the contact too when this lead was the only thing holding it (never when they have a deal or
 * partner record); calls keep their history. Refuses a converted lead. Audited.
 */
export async function deleteLeadAction(leadId: string): Promise<{ error?: string }> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => deleteLead(tx, { leadId, actorUserId: user.id }));
  } catch (e) {
    return actionError(e, "Delete failed");
  }
  revalidatePath("/leads");
  revalidatePath("/contacts");
  redirect("/leads");
}

export type AgentFeedbackState = ActionState<{
  /** The post in Slack; null when Slack would not give one. */
  permalink?: string | null;
  /** The same text went a moment ago, so nothing new was posted. */
  alreadySent?: boolean;
  /** Echoed back on a refusal so the dialog keeps it (`lib/form-values`). */
  values?: Record<string, string>;
}>;

/**
 * Posted to the agents' Slack channel under the person's name and noted on the lead's timeline. Anyone who
 * can edit the lead may send it.
 */
export async function sendAgentFeedbackAction(
  leadId: string,
  _previous: AgentFeedbackState,
  formData: FormData,
): Promise<AgentFeedbackState> {
  const user = await requireUser();
  try {
    const sent = await sendAgentFeedback(db, {
      leadId,
      text: String(formData.get("text") ?? ""),
      actorUserId: user.id,
    });
    return { ok: true, permalink: sent.permalink, ...(sent.alreadySent ? { alreadySent: true } : {}) };
  } catch (err) {
    return { ...actionError(err, "The feedback could not be sent. Try again."), values: formValues(formData) };
  } finally {
    // A refusal too: a post Slack did not confirm leaves its note on the timeline.
    revalidatePath(`/leads/${leadId}`);
  }
}
