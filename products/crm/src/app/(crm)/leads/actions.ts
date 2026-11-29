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
  LEAD_WORKING_STAGES,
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
  /** Set when the manual create hit a duplicate — the form offers "create anyway". */
  duplicate?: { contactId: string; name: string; reason: string };
  /**
   * What was submitted, echoed back on a refusal only. React 19 resets the form
   * on every submit, so this is what the fields' `defaultValue` restores from —
   * see `lib/form-values`.
   */
  values?: Record<string, string>;
}>;

/** Log a communication on a lead, on any channel on the outreach channel list
 * (PROC-13): `logLeadComm`, the service `log_outreach` shares. LinkedIn says
 * which way it went with Log outreach or Log reply as `direction`. */
export async function logLeadCommAction(
  _previous: LeadActionState,
  formData: FormData,
): Promise<LeadActionState> {
  const user = await requireUser();
  const leadId = String(formData.get("leadId") || "");
  if (!leadId) return { error: "Write something first." };
  // The follow-up the activity composer offers elsewhere, here too: the next touch, on a working day.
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

/** Queue a Lusha enrichment for each selected lead's contact — fanned out to the
 * worker, staggered so a big batch respects Lusha's rate limit without blocking
 * this request. Non-blocking: the leads fill in over the next few minutes. */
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

/** Advance a lead between working stages — the detail stepper. Silently no-ops
 * on a lost race or a terminal lead; a stage that needs a blank required field
 * (Corwin) comes back with the sentence and the fields to fill in. */
export async function advanceLeadStatusAction(formData: FormData): Promise<RequiredRefusal> {
  const user = await requireUser();
  const leadId = String(formData.get("leadId") || "");
  const to = String(formData.get("to") || "");
  // The service holds `to` to the lead stage list (an admin's own stages are working stages too).
  if (!leadId || !to) return {};
  // The stage bar's "Was the earlier move a mistake?" on a move back; anything
  // else (a forward move, a form posted without script) is no answer.
  const answer = formData.get("earlierMoveWasMistake");
  const earlierMoveWasMistake = answer === "true" ? true : answer === "false" ? false : null;
  try {
    await db.transaction(async (tx) => {
      await advanceLeadStatus(tx, { leadId, to: to as LeadWorkingStage, actorUserId: user.id, earlierMoveWasMistake });
      await enforceRequired(tx, "lead", leadId);
    });
  } catch (err) {
    if (err instanceof RequiredFieldsError) return { error: err.message, missing: err.missing };
    // terminal lead or lost race — fall through and revalidate.
  }
  revalidatePath("/leads");
  revalidatePath(`/leads/${leadId}`);
  // The discovery stages are the Opportunities board's first columns.
  revalidatePath("/deals");
  return {};
}

/** A move refused for blank required fields: the sentence, and the fields a popup can ask for. */
type RequiredRefusal = { error?: string; missing?: MissingField[] };

/**
 * Discovery sat on the stage bar, with the day the meeting happened: it writes
 * the Sat meeting and moves the lead (`recordDiscoveryHappened`), since a
 * company counts as sat only through a Sat meeting. A refusal (a meeting later
 * today that has not started yet, a lead a teammate just disqualified) is shown
 * in the dialog. Posted without script, the bar moves the lead with no day and
 * no Sat meeting written.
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

/** Assign a lead to a rep from the lead page's owner field (empty value =
 * unassign, back to the shared inbox). A refusal comes back to the field. */
export async function assignLeadAction(leadId: string, ownerId: string): Promise<{ error?: string }> {
  return assignOwnerAction("/leads", leadId, ownerId, (tx, owner, actorUserId) =>
    assignLead(tx, { leadId, ownerId: owner, actorUserId }),
  );
}

/** Save the lead detail's Edit modal. Person fields (name/email/phone/…) go to the
 * CONTACT; the lead-qualification fields the page displays — Lead Source / Vertical /
 * Company Size — go to the LEAD (its own columns are what the detail page, export and
 * MCP read, so editing only the contact's copy never showed). One transaction. */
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
  // Which half of this patch belongs to which record is the whole bug, so it
  // lives in one tested place rather than in a destructure here.
  const { contactPatch, leadPatch, companyName } = splitLeadContactPatch(parsed.data);
  try {
    await db.transaction(async (tx) => {
      await updateContact(tx, contactId, contactPatch, user.id, { attributeHistory: true });
      // Blank detaches; a name that is new to us becomes a company, the same rule
      // `updateContact` applies to its own `companyName`.
      const companyId =
        companyName === undefined
          ? undefined
          : companyName
            ? await findOrCreateCompany(tx, companyName)
            : null;
      const patch = { ...leadPatch, ...(companyId !== undefined ? { companyId } : {}) };
      await updateLead(tx, leadId, patch, user.id);
      // The Edit form sends every field it shows, so each is checked (Corwin).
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

/** Fields the inline (double-click) editor may patch on the lead itself. Lead
 * Source / Vertical / Company Size live on the lead (they diverge from the
 * contact's own copy — see updateLeadContactAction) and are shown from lead.*. */
const LEAD_INLINE_FIELDS = ["leadSource", "vertical", "companySize", "location"] as const;
type LeadInlineField = (typeof LEAD_INLINE_FIELDS)[number];

/** Length checks only. Lead Source and Company Size are checked against the
 * instance's configured lists in the action below rather than by a `z.enum`
 * here: the offered set moved into `app_settings`, and this schema was still
 * closing it on the compiled-in fallback — so the cell's dropdown offered
 * exactly the values its own Save refused. */
const leadFieldSchema = z.object({
  leadSource: z.string().max(40).optional(),
  companySize: z.string().max(40).optional(),
  vertical: z.string().max(200).optional(),
  location: z.string().max(200).optional(),
});

/** Save a single lead-scoped field from the inline editor (bound to leadId). */
export async function patchLeadFieldAction(
  leadId: string,
  field: LeadInlineField,
  value: string,
): Promise<{ error?: string }> {
  const user = await requireUser();
  if (!LEAD_INLINE_FIELDS.includes(field)) return { error: "Invalid field" };
  // "" clears (updateLead maps "" → null); any non-blank value must pass the same
  // enum/length checks the contact & company inline patches apply.
  if (value !== "") {
    const parsed = leadFieldSchema.safeParse({ [field]: value.trim() });
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
    if (field === "leadSource" || field === "companySize") {
      const settings = await getSettings(db);
      const offered =
        field === "leadSource"
          ? offeredOption(settings.leadSources, value.trim())
          : offeredOption(settings.companySizes, value.trim());
      // Reachable when Settings changed under an open page, so the sentence
      // says which list (the lead source's names it, as every other path
      // refusing one does) and that reloading will show it.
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
 * The fill-in popup of a stage move refused for blank required fields (Corwin):
 * the company by name (found or made, as the inline cell does), the
 * vertical and region, and the lead's own fields, in one transaction and
 * checked as an edit of those fields. The popup then makes the move again.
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

/** Mass-import leads from an uploaded CSV (auto-maps columns via guessMapping). */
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
    // A column headed with a lead field's label or key fills that field (Corwin).
    const fields = await activeCustomFields(tx, "lead");
    // "When someone is already here" on the upload card (PLAT-17): skip them, or fill their blanks.
    const onDuplicate = formData.get("onDuplicate") === "fill_blanks" ? "fill_blanks" : "skip";
    return commitLeadsImport(tx, csv.rows, mapCustomHeaders(csv.headers, csv.mapping, fields), csv.brandId, user.id, fields, onDuplicate);
  });
}

/** Qualify a lead into a deal. The contact always comes from the lead itself
 * (qualifyLead re-derives it under lock), so a tampered hidden field can't
 * retarget the deal. `target` is an open opportunity's id to join, or "new";
 * each `bring` is another lead from the same meeting to put on the same one.
 * Redirects to the opportunity. */
export async function qualifyLeadAction(
  _previous: LeadActionState,
  formData: FormData,
): Promise<LeadActionState> {
  const user = await requireUser();
  // Same as the manual create: a refusal returns, so it has to bring the deal
  // value and expected close back with it.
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
    // Blank means "the instance's default" — createDeal resolves it. Naming USD
    // here would hard-code Codefox's own billing currency back into the path
    // this PR just took it out of.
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
      // A conversion is checked as the lead at Converted and the opportunity it makes (Corwin).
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
 * The lead page's Disqualify form: a reason, a note, and at Discovery booked
 * "Did the discovery happen?". A Yes with its day writes a Sat meeting before
 * the lead drops out, so the company counts as sat (`dropOutLead`). A refusal
 * is shown on the form; a lead a teammate just converted is one.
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
 * Reopen a disqualified lead from its page (K4): the service the MCP
 * `reopen_lead` calls, refused the same way (its reason must be one that can
 * reopen; a do-not-call contact stays closed), and the stage's required
 * fields hold as on any move.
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

/** Disqualify several working leads at once (clear spam / triage in one go).
 * Each is disqualified under its own guard, so a converted lead in the set is
 * skipped rather than failing the batch. */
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
        // Converted or vanished lead in the selection — skip it, keep the batch going.
      }
    }
  });
  revalidatePath("/leads");
}

/** Assign to… on the bulk bar: each lead through `assignLead`, as the Owner cell (empty = back to the shared inbox). */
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

/** Move to stage… on the bulk bar: each lead through the stepper's move and the stage's required fields. */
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

/** Delete several leads at once (Bastian: "some are just taking up
 * space"). Each goes through `deleteLead` on its own, so a converted lead in
 * the set is skipped rather than failing the batch. */
export async function bulkDeleteLeadsAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const leadIds = formData.getAll("leadId").map(String).filter(Boolean);
  if (leadIds.length === 0) return;
  await db.transaction(async (tx) => {
    for (const leadId of leadIds) {
      try {
        await tx.transaction((sp) => deleteLead(sp, { leadId, actorUserId: user.id }));
      } catch {
        // Converted or vanished lead in the selection: skip it, keep the batch going.
      }
    }
  });
  revalidatePath("/leads");
  revalidatePath("/contacts");
}

/** Manually log an inbound lead (phone-in / referral). */
export async function createLeadAction(
  _previous: LeadActionState,
  formData: FormData,
): Promise<LeadActionState> {
  const user = await requireUser();
  // Every exit below this line is a refusal — the good path redirects — and each
  // one has to carry the submission back, or React's form reset leaves the rep
  // reading the error over twelve empty fields.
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
          ? "Add a name and at least an email, a mobile or the HQ / switchboard number."
          : renameLead("Please check the lead details.", options.leadNoun),
      values,
    };
  }

  // The two dropdown fields are closed on the list the dropdown was drawn
  // from, even before an admin has saved one: here the form is the only
  // source, so anything it did not offer was hand-crafted or drawn from an
  // older list. The set is per-instance, so the check sits where the settings
  // are readable: the same move `resolveCurrency` made for currencies.
  // `createInboundLead` checks the lead source again, on the saved list.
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

  // The leads' own fields the form asked for, saved in the lead's transaction
  // so a refused value saves nothing (Corwin).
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
        // A rep who adds a lead by hand owns it (Bastian) — not the shared inbox.
        ownerId: user.id,
        // Manual add: pull in prior calls to this number + backfill their mail.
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
        // The form's one live region, so the reason is said in words: the box
        // under it never says why a person-at-a-company match was made.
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
  // The company page's Add person goes back to the company; nothing else may
  // name a destination.
  const next = String(formData.get("next") ?? "");
  if (/^\/companies\/[\w-]+$/.test(next)) {
    revalidatePath(next);
    redirect(next);
  }
  redirect("/leads");
}

/** Flag an existing sales lead as a Potential Partnership Lead — reuses the lead's
 * own contact + company (so no duplicate contact is created), and the acting rep
 * owns the new partner lead. Redirects to it. */
export async function addLeadAsPartnerLeadAction(
  leadId: string,
  formData: FormData,
): Promise<void> {
  // The card that calls this is not drawn with the module off, but a server
  // action is addressable by its id — and this one writes a row whose only home
  // is `/partner-leads`, which the proxy then refuses.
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
 * Delete a lead — for a bad capture or a test record. Removes the contact too when
 * this lead was the only thing holding it (never when they have a deal or partner
 * record); calls keep their history either way. Refuses a converted lead. Audited.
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
  /** The post in Slack, for the toast's Open in Slack; null when Slack would not give one. */
  permalink?: string | null;
  /** The same text went a moment ago, so nothing new was posted. */
  alreadySent?: boolean;
  /** What was typed, echoed back on a refusal so the dialog keeps it (`lib/form-values`). */
  values?: Record<string, string>;
}>;

/**
 * Feedback to the outbound agents from the lead page: posted to their Slack
 * channel under the person's name and noted on the lead's timeline
 * (`sendAgentFeedback`, the service `send_agent_feedback` shares). Anyone who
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
    // A refusal too: a post Slack did not confirm leaves its note on the timeline, which the error says to look at.
    revalidatePath(`/leads/${leadId}`);
  }
}
