import { businessIsoString } from "@/common/business-days";
import { toCsv } from "@/modules/contacts/export";
import { withCustomColumns, type CustomField, type RelationNames } from "@/modules/custom-fields/values";
import type { LeadRow } from "./repository";

/**
 * Columns follow the list's order, and the headers are ones `guessMapping` recognises, so an edited export
 * imports straight back. The exception is "Source (system)": a bare "Source" would be read as the
 * free-text lead source on the way in. Direct and HQ phone and LinkedIn are not on the screen but are here
 * because the importer reads them. **Status** is the stage's name on the list, not its slug.
 */
export function leadsToCsv(
  rows: LeadRow[],
  stage: (slug: string) => string = (slug) => slug,
  custom: readonly CustomField[] = [],
  /** A relation's records, so its cell names the record. */
  names?: RelationNames,
  /** `leadSourceLabel`; the importer reads the name back by its slug. */
  sourceName: (value: string) => string = (value) => value,
  /** "Manual", not "manual". */
  channelName: (value: string) => string = (value) => value,
): string {
  const headers = [
    "Name",
    "Job title",
    "Company",
    "Email",
    "Phone",
    "Direct phone",
    "HQ phone",
    "LinkedIn",
    "Lead source",
    "Source (system)",
    "Status",
    "Region",
    "Owner",
    "Deal",
    "Received",
  ];
  const body = rows.map((r) => [
    r.contactName,
    r.jobTitle ?? "",
    r.companyName ?? "",
    r.email ?? "",
    r.phone ?? "",
    r.directPhone ?? "",
    r.hqPhone ?? "",
    r.linkedinUrl ?? "",
    r.lead.leadSource ? sourceName(r.lead.leadSource) : "",
    channelName(r.lead.source),
    stage(r.lead.status),
    r.lead.location ?? "",
    r.ownerName ?? "",
    r.dealTitle ?? "",
    businessIsoString(r.lead.createdAt),
  ]);
  return toCsv(...withCustomColumns(headers, body, custom, rows.map((r) => r.lead.customFields), names));
}
