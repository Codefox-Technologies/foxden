import { businessIsoString } from "@/common/business-days";
import { toCsv } from "@/modules/contacts/export";
import type { PartnerLeadRow } from "./repository";

/**
 * The columns must include every one the importer reads back (Direct and HQ phone, LinkedIn), as
 * `public/partnership-leads-example.csv` lists them.
 */
export function partnerLeadsToCsv(rows: PartnerLeadRow[]): string {
  const headers = [
    "Name",
    "Job title",
    "Company",
    "Email",
    "Phone",
    "Direct phone",
    "HQ phone",
    "LinkedIn",
    "Status",
    "Kind",
    "Nature of partnership",
    "Region",
    "Owner",
    "Added",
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
    r.partnerLead.status,
    r.partnerLead.kind,
    r.partnerLead.partnershipNature ?? "",
    r.partnerLead.location ?? "",
    r.ownerName ?? "",
    businessIsoString(r.partnerLead.createdAt),
  ]);
  return toCsv(headers, body);
}
