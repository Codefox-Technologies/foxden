import { db } from "@/db/client";
import { domainFromWebsite } from "./capture-util";
import { recordActivity } from "@/modules/activities/service";
import { getContactWithCompany } from "@/modules/contacts/repository";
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

/** Build Lusha's lookup key from a CRM contact: email > LinkedIn > name + company. */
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
 * Enrich one CRM contact from Lusha. Loads the contact, asks Lusha, folds the hit
 * into a fill-blanks patch (via `updateContact`, so phone/email normalization +
 * audit are reused), and drops a timeline note recording what was filled, the
 * credit cost, and any Do-Not-Call warning. The Lusha call happens outside the
 * transaction; only the DB writes are transactional.
 */
export async function enrichContact(input: {
  contactId: string;
  actorUserId: string;
  // Single interactive enrich passes true so a newly-filled mobile relinks prior
  // calls; bulk-enrich jobs leave it off (see contacts/service updateContact).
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
  const { patch, filled, doNotCall } = mapLushaToContactPatch(outcome.contact, existing);
  const sources = provenanceOf(outcome.contact, {
    endpoint: "search_and_enrich",
    creditsCharged: outcome.creditsCharged,
    status: outcome.status,
    statusReason: outcome.statusReason,
  });

  await db.transaction(async (tx) => {
    // Write when anything changed — including a newly-raised Do-Not-Call flag,
    // which is a patch key even when no blank field was filled.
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
      body: doNotCall ? "⚠ Lusha flagged this mobile as Do Not Call." : null,
      // Where each phone and email came from (Lusha's own data or Data Waterfall), so a
      // scoreboard can count the waterfall's added hits from the timeline.
      payload: { lusha: sources },
    });
  });

  return { ok: true, filled, creditsCharged: outcome.creditsCharged, doNotCall, sources };
}
