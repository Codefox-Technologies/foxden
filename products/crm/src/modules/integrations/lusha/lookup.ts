import { db } from "@/db/client";
import { defaultPipeline } from "@/modules/pipelines/service";
import { getSettings, intakeLeadSource } from "@/modules/settings/registry";
import { domainFromWebsite } from "./capture-util";
import { enrichPerson, type LushaFailReason } from "./client";
import { createLeadFromLusha } from "./prospecting";
import { foundSummary, type LushaProvenance, type LushaReadiness, provenanceOf, readinessOf, viaOf } from "./source";
import type { LushaPersonQuery } from "./types";

interface LushaLookupInput {
  name?: string;
  firstName?: string;
  lastName?: string;
  companyName?: string;
  companyDomain?: string;
  jobTitle?: string;
  linkedinUrl?: string;
  email?: string;
  /** Create the contact and lead in the same call, only when the person is ready. */
  importIfReady?: boolean;
  actorUserId: string;
}

type LushaLookupResult =
  | {
      ok: true;
      found: true;
      person: { name: string; jobTitle: string | null; companyName: string | null; linkedinUrl: string | null; location: string | null };
      phones: { number: string; type: string; doNotCall: boolean; via: "lusha" | "waterfall"; provider: string }[];
      emails: { email: string; type: string; via: "lusha" | "waterfall"; provider: string }[];
      hasEmail: boolean;
      hasWorkEmail: boolean;
      readiness: LushaReadiness;
      creditsCharged: number;
      sources: LushaProvenance;
      created: boolean;
      leadId?: string;
      contactId?: string;
      /** Why `importIfReady` did not create: the readiness reason, no_pipeline, error, or already_a_lead (then `leadId` is their lead). */
      notCreatedReason?: string;
    }
  | { ok: true; found: false; creditsCharged: 0 }
  | { ok: false; reason: "no_identity" | LushaFailReason; detail?: string };

/** The lookup key Lusha's search-and-enrich needs: LinkedIn > email > name + domain > name + company. */
export function lookupQuery(input: Omit<LushaLookupInput, "actorUserId">): LushaPersonQuery | null {
  if (input.linkedinUrl?.trim()) return { linkedinUrl: input.linkedinUrl.trim() };
  if (input.email?.trim()) return { email: input.email.trim() };
  let first = input.firstName?.trim() ?? "";
  let last = input.lastName?.trim() ?? "";
  if ((!first || !last) && input.name?.trim()) {
    const parts = input.name.trim().split(/\s+/);
    if (parts.length >= 2) {
      first ||= parts.slice(0, -1).join(" ");
      last ||= parts.at(-1) ?? "";
    }
  }
  if (!first || !last) return null;
  const domain = input.companyDomain ? domainFromWebsite(input.companyDomain) ?? input.companyDomain.trim().replace(/^www\./, "") : null;
  if (domain) return { firstName: first, lastName: last, companyDomain: domain };
  if (input.companyName?.trim()) return { firstName: first, lastName: last, companyName: input.companyName.trim() };
  return null;
}

/**
 * Reveal one named person from Lusha and return what came back, without writing
 * anything to the CRM (a named decider from the SDR's people feed
 * who is not in Lusha's prospect search had no route that did not create a
 * record first, and Bastian's rule is that nothing goes into Fennec without a
 * mobile). Spends Lusha credits on a match, Data Waterfall included. With
 * `importIfReady`, the contact and lead are created in the same call, and only
 * when the person is ready under the workspace's `prospect_ready_when` (INT-09).
 */
export async function lushaPersonLookup(input: LushaLookupInput): Promise<LushaLookupResult> {
  const query = lookupQuery(input);
  if (!query) return { ok: false, reason: "no_identity", detail: "give a LinkedIn URL, an email, or a full name with the company name or domain" };

  const outcome = await enrichPerson(query);
  if (!outcome.ok) {
    if (outcome.reason === "not_found") return { ok: true, found: false, creditsCharged: 0 };
    return { ok: false, reason: outcome.reason, detail: outcome.detail };
  }
  const c = outcome.contact;
  const sources = provenanceOf(c, {
    endpoint: "search_and_enrich",
    creditsCharged: outcome.creditsCharged,
    status: outcome.status,
    statusReason: outcome.statusReason,
  });
  const readiness = readinessOf(c, (await getSettings(db)).prospectReadyWhen);
  const { hasEmail, hasWorkEmail } = foundSummary(c);
  const base = {
    ok: true as const,
    found: true as const,
    person: {
      name: (c.fullName ?? `${c.firstName ?? ""} ${c.lastName ?? ""}`).trim(),
      jobTitle: c.jobTitle?.title ?? input.jobTitle ?? null,
      companyName: c.company?.name ?? input.companyName ?? null,
      linkedinUrl: c.socialLinks?.linkedin ?? input.linkedinUrl ?? null,
      location: c.location?.country ?? null,
    },
    phones: (c.phones ?? [])
      .filter((p) => p.number)
      .map((p) => ({ number: p.number!, type: p.type ?? "unknown", doNotCall: Boolean(p.doNotCall), via: viaOf(p.dataSource), provider: p.dataSource ?? "lusha" })),
    emails: (c.emails ?? [])
      .filter((e) => e.email)
      .map((e) => ({ email: e.email!, type: e.type ?? "unknown", via: viaOf(e.dataSource), provider: e.dataSource ?? "lusha" })),
    hasEmail,
    hasWorkEmail,
    readiness,
    creditsCharged: outcome.creditsCharged,
    sources,
  };
  if (!input.importIfReady) return { ...base, created: false };
  if (!readiness.ready) return { ...base, created: false, notCreatedReason: readiness.reason };

  const pipeline = await defaultPipeline(db);
  if (!pipeline) return { ...base, created: false, notCreatedReason: "no_pipeline" };
  try {
    const leadSource = await intakeLeadSource(db, "lusha");
    const made = await createLeadFromLusha(
      // A person Lusha returned without a company name keeps the one the caller named.
      { ...c, company: c.company ?? (input.companyName ? { name: input.companyName } : null) },
      { pipeline, leadSource, sourceDetail: "lusha-lookup", sources, fallbackJobTitle: input.jobTitle, actorUserId: input.actorUserId },
    );
    if (!made.created) return { ...base, created: false, notCreatedReason: "already_a_lead", leadId: made.leadId, contactId: made.contactId };
    return { ...base, created: true, leadId: made.leadId, contactId: made.contactId };
  } catch (e) {
    return { ...base, created: false, notCreatedReason: `error: ${e instanceof Error ? e.message.slice(0, 200) : "unknown"}` };
  }
}

