import { businessIsoString } from "@/common/business-days";
import { toCsv } from "@/modules/contacts/export";
import type { PartnerLeadRow } from "./repository";

/**
 * Serialize the partnership-leads bucket (as listed) to RFC-4180 CSV.
 *
 * Direct/HQ phone and LinkedIn ride along with Email and Phone for the same
 * reason as the sales-leads export: `listPartnerLeads` already joins them,
 * `public/partnership-leads-example.csv` advertises them as importable, and the
 * importer reads them back — so leaving them out handed operators less than the
 * template the CRM gives them.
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
