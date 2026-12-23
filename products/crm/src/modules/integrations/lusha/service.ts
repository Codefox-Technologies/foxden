import { db } from "@/db/client";
import { domainFromWebsite } from "./capture-util";
import { recordActivity } from "@/modules/activities/service";
import { getContactWithCompany } from "@/modules/contacts/repository";
import { flagAllowed, keepFlag } from "@/modules/calls/blocked-numbers";
import { updateContact } from "@/modules/contacts/service";
import { enrichPerson } from "./client";
import { type ExistingContactFields, mapLushaToContactPatch } from "./mapping";
import { type LushaProvenance, provenanceLabel, provenanceOf } from "./source";
import type { LushaFailureReason, LushaPersonQuery } from "./types";

type EnrichContactResult =
  | { ok: true; filled: string[]; creditsCharged: number; doNotCall: boolean; sources: LushaProvenance }
  | {
      ok: false;
      reason: "no_contact" | LushaFailureReason;
      detail?: string;
    };

/** Email, then LinkedIn, then name and company. */
function buildQuery(
  contact: {
    firstName: string;
    lastName: string;
    email: string | null;
    linkedinUrl: string | null;
  },
  company: { name: string | null; website: string | null } | null,
): LushaPersonQuery | null {
  if (contact.email) return { email: contact.email };
  if (contact.linkedinUrl) return { linkedinUrl: contact.linkedinUrl };
  if (contact.firstName && contact.lastName) {
    const domain = domainFromWebsite(company?.website ?? null);
    if (domain) {
      return { firstName: contact.firstName, lastName: contact.lastName, companyDomain: domain };
    }
    if (company?.name) {
      return { firstName: contact.firstName, lastName: contact.lastName, companyName: company.name };
    }
  }
  return null;
}

/**
 * Goes through `updateContact`, so numbers and addresses are normalised and audited. The timeline note
 * says what was filled, the credit cost and any Do-Not-Call warning. The Lusha call stays outside the
 * transaction.
 */
export async function enrichContact(input: {
  contactId: string;
  actorUserId: string;
  // On for one interactive enrich, so a newly filled mobile links prior calls; off for bulk jobs.
  attributeHistory?: boolean;
}): Promise<EnrichContactResult> {
  const row = await getContactWithCompany(db, input.contactId);
  if (!row) return { ok: false, reason: "no_contact" };
  const { contact, company } = row;

  const query = buildQuery(contact, company);
  if (!query) return { ok: false, reason: "no_identity" };

  const outcome = await enrichPerson(query);
  if (!outcome.ok) return { ok: false, reason: outcome.reason, detail: outcome.detail };

  const existing: ExistingContactFields = {
    email: contact.email,
    phone: contact.phone,
    hqPhone: contact.hqPhone,
    directPhone: contact.directPhone,
    jobTitle: contact.jobTitle,
    linkedinUrl: contact.linkedinUrl,
    location: contact.location,
    lastName: contact.lastName,
    hasCompany: Boolean(contact.companyId),
    doNotCall: contact.doNotCall,
  };
  const { patch, filled, doNotCall: flags, flagged } = mapLushaToContactPatch(outcome.contact, existing);
  const sources = provenanceOf(outcome.contact, {
    endpoint: "search_and_enrich",
    creditsCharged: outcome.creditsCharged,
    status: outcome.status,
    statusReason: outcome.statusReason,
  });

  const doNotCall = await db.transaction(async (tx) => {
    // A manager allowed calls to this number: the same flag marks them no more.
    const allowed = flags && (await flagAllowed(tx, flagged, contact.id));
    if (allowed) delete patch.doNotCall;
    else if (flags) await keepFlag(tx, { provider: "Lusha", number: flagged, contactId: contact.id, actorUserId: input.actorUserId });
    // A newly raised Do-Not-Call flag counts, even when no blank field was filled.
    if (Object.keys(patch).length > 0) {
      await updateContact(tx, contact.id, patch, input.actorUserId, {
        attributeHistory: input.attributeHistory,
      });
    }
    const summary = filled.length > 0 ? `filled ${filled.join(", ")}` : "no new fields";
    await recordActivity(tx, {
      kind: "system",
      subjectType: "contact",
      subjectId: contact.id,
      actorUserId: input.actorUserId,
      title: `Enriched from ${provenanceLabel(sources)}: ${summary} · ${outcome.creditsCharged} credit${
        outcome.creditsCharged === 1 ? "" : "s"
      }`,
      body: allowed
        ? "Lusha flags this mobile as Do Not Call. Calls were allowed here."
        : flags ? "⚠ Lusha flagged this mobile as Do Not Call." : null,
      // So the waterfall's added hits can be counted from the timeline.
      payload: { lusha: sources },
    });
    return flags && !allowed;
  });

  return { ok: true, filled, creditsCharged: outcome.creditsCharged, doNotCall, sources };
}
