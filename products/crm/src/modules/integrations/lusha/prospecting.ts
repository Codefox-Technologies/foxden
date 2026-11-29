import { db } from "@/db/client";
import { recordActivity } from "@/modules/activities/service";
import { checkCustomValues, setCustomValues } from "@/modules/custom-fields/service";
import { defaultPipeline } from "@/modules/pipelines/service";
import { createInboundLead } from "@/modules/leads/service";
import { getSettings, intakeLeadSource } from "@/modules/settings/registry";
import {
  revealProspects,
  searchProspects as searchProspectsClient,
  type LushaSearchOutcome,
} from "./client";
import { type ExistingContactFields, mapLushaToContactPatch } from "./mapping";
import { foundSummary, type LushaProvenance, type LushaReadiness, provenanceLabel, provenanceOf, readinessOf } from "./source";
import type { LushaContact, LushaProspectFilters } from "./types";

/**
 * A reveal fills into an all-empty record, so `mapLushaToContactPatch` against
 * this blank returns the whole revealed person as a patch (work-email preference,
 * phone bucketing, DNC — all reused from one-click enrichment).
 */
const BLANK: ExistingContactFields = {
  email: null,
  phone: null,
  hqPhone: null,
  directPhone: null,
  jobTitle: null,
  linkedinUrl: null,
  location: null,
  lastName: "",
  hasCompany: false,
  doNotCall: false,
};

/** Search Lusha by ICP filters — masked candidates, thin service pass-through. */
export function searchProspects(
  filters: LushaProspectFilters,
  page = 0,
): Promise<LushaSearchOutcome> {
  return searchProspectsClient(filters, page);
}

interface ImportedProspect {
  contactId: string;
  leadId: string;
  name: string;
  /** False when the person already had a lead: `leadId` is that one, untouched. */
  created: boolean;
}

/** What one revealed candidate came to: created, or held with the reason and what Lusha found (no numbers or addresses). */
interface ProspectRevealResult {
  contactId: string; // the candidate's Lusha id
  name: string;
  created: boolean;
  leadId?: string;
  reason?: LushaReadinessReason | "no_data" | "error" | "already_a_lead";
  phones: ReturnType<typeof foundSummary>["phones"];
  hasEmail: boolean;
  hasWorkEmail: boolean;
}

type LushaReadinessReason = Extract<LushaReadiness, { ready: false }>["reason"];

type ImportProspectsResult =
  | {
      ok: true;
      created: ImportedProspect[];
      skipped: number; // reveals with no data / no reachable email or phone
      errors: number; // rows that threw during lead creation
      creditsCharged: number;
      /** Revealed but not created under `onlyIfReady`: not ready under `prospect_ready_when`. */
      held: number;
      /** One row per revealed candidate, in reveal order. */
      results: ProspectRevealResult[];
      /** The prospecting reveal does not mark each point's source; see `source.ts`. */
      sources: LushaProvenance;
    }
  | { ok: false; reason: string; detail?: string };

/**
 * Create one rep-owned outbound lead from a revealed Lusha person, in its own
 * transaction, and record where its phones and emails came from on the
 * contact's timeline. Shared by `importProspects` and `lushaPersonLookup`.
 * Somebody who already has a lead keeps it (`keepExistingLead`): the reveal
 * still fills their blanks and is noted, but no second lead is opened.
 */
export async function createLeadFromLusha(
  contact: LushaContact,
  opts: {
    pipeline: { brandId: string };
    leadSource: Awaited<ReturnType<typeof intakeLeadSource>>;
    sourceDetail: string;
    sources: LushaProvenance;
    customFields?: Record<string, unknown>;
    fallbackJobTitle?: string;
    actorUserId: string;
  },
): Promise<ImportedProspect> {
  const { patch, doNotCall } = mapLushaToContactPatch(contact, BLANK);
  const firstName = contact.firstName ?? contact.fullName ?? "Unknown";
  const lastName = patch.lastName ?? contact.lastName ?? "";
  const made = await db.transaction(async (tx) => {
    const res = await createInboundLead(tx, {
      firstName,
      lastName,
      email: patch.email ?? null,
      phone: patch.phone ?? null,
      hqPhone: patch.hqPhone ?? null,
      directPhone: patch.directPhone ?? null,
      jobTitle: patch.jobTitle ?? opts.fallbackJobTitle ?? null,
      linkedinUrl: patch.linkedinUrl ?? null,
      companyName: patch.companyName ?? null,
      location: patch.location ?? null,
      vertical: contact.company?.industry ?? null,
      doNotCall,
      brandId: opts.pipeline.brandId,
      source: "outbound",
      sourceDetail: opts.sourceDetail,
      leadSource: opts.leadSource,
      actorUserId: opts.actorUserId,
      ownerId: opts.actorUserId,
      keepExistingLead: true,
      createSlaTask: false,
    });
    if (opts.customFields && res.createdLead) await setCustomValues(tx, { entity: "lead", recordId: res.leadId, values: opts.customFields, actorUserId: opts.actorUserId });
    await recordActivity(tx, {
      kind: "system",
      subjectType: "contact",
      subjectId: res.contactId,
      actorUserId: opts.actorUserId,
      title: `Revealed from ${provenanceLabel(opts.sources)}`,
      body: null,
      payload: { lusha: opts.sources },
    });
    return res;
  });
  return { contactId: made.contactId, leadId: made.leadId, name: `${firstName} ${lastName}`.trim(), created: made.createdLead };
}

/**
 * Reveal the selected candidates and import each as a fresh, rep-owned outbound
 * lead. One reveal call for the whole batch; each lead is then created in its own
 * transaction so a single bad row never discards the rest (every reveal is paid).
 * Fill-blanks + DNC-set-only are handled downstream by `createOrMergeContact`.
 *
 * `onlyIfReady` (Bastian: "If there is no mobile number you can find,
 * it doesn't go into Fennec"): the reveal still runs and is paid, but a person
 * who is not ready under the workspace's `prospect_ready_when` (INT-09) is not
 * written at all; the result says what was found and why it was held.
 */
export async function importProspects(input: {
  requestId: string;
  contactIds: string[];
  /** The same values for the leads' own fields on every lead made (Corwin), checked before the reveal spends anything. */
  customFields?: Record<string, unknown>;
  onlyIfReady?: boolean;
  actorUserId: string;
}): Promise<ImportProspectsResult> {
  const pipeline = await defaultPipeline(db);
  if (!pipeline) return { ok: false, reason: "no_pipeline", detail: "run npm run db:bootstrap" };
  if (input.customFields) await checkCustomValues(db, "lead", input.customFields);
  // Before the reveal, which is what costs credits: "lusha" while it is one of
  // the workspace's lead sources, otherwise none (a refusal, in development).
  const leadSource = await intakeLeadSource(db, "lusha");
  // What ready means here is the workspace's (INT-09, `prospect_ready_when`).
  const { prospectReadyWhen } = await getSettings(db);

  const outcome = await revealProspects(input.requestId, input.contactIds);
  if (!outcome.ok) return { ok: false, reason: outcome.reason, detail: outcome.detail };

  const created: ImportedProspect[] = [];
  const results: ProspectRevealResult[] = [];
  let skipped = 0;
  let errors = 0;
  let held = 0;
  const everyone: LushaContact = { phones: [], emails: [] };

  for (const { contactId, contact } of outcome.revealed) {
    if (!contact) {
      skipped++;
      results.push({ contactId, name: "", created: false, reason: "no_data", phones: [], hasEmail: false, hasWorkEmail: false });
      continue;
    }
    everyone.phones!.push(...(contact.phones ?? []));
    everyone.emails!.push(...(contact.emails ?? []));
    const found = foundSummary(contact);
    const name = (contact.fullName ?? `${contact.firstName ?? ""} ${contact.lastName ?? ""}`).trim();
    const { patch } = mapLushaToContactPatch(contact, BLANK);
    // A lead needs at least one way to reach the person; skip empty reveals so we
    // don't create nameless, uncontactable rows.
    if (!patch.email && !patch.phone && !patch.directPhone && !patch.hqPhone) {
      skipped++;
      results.push({ contactId, name, created: false, reason: "no_data", ...found });
      continue;
    }
    const ready = readinessOf(contact, prospectReadyWhen);
    if (input.onlyIfReady && !ready.ready) {
      held++;
      results.push({ contactId, name, created: false, reason: ready.reason, ...found });
      continue;
    }
    try {
      const sources = provenanceOf(contact, { endpoint: "prospecting_enrich", creditsCharged: 0 });
      const made = await createLeadFromLusha(contact, {
        pipeline,
        leadSource,
        sourceDetail: "lusha-prospecting",
        sources,
        customFields: input.customFields,
        actorUserId: input.actorUserId,
      });
      if (made.created) created.push(made);
      results.push(
        made.created
          ? { contactId, name: made.name, created: true, leadId: made.leadId, ...found }
          : { contactId, name: made.name, created: false, reason: "already_a_lead", leadId: made.leadId, ...found },
      );
    } catch {
      errors++;
      results.push({ contactId, name, created: false, reason: "error", ...found });
    }
  }

  return {
    ok: true,
    created,
    skipped,
    errors,
    creditsCharged: outcome.creditsCharged,
    held,
    results,
    sources: provenanceOf(everyone, { endpoint: "prospecting_enrich", creditsCharged: outcome.creditsCharged }),
  };
}
